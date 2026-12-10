// Built-in profiles on upgrade (merge rehearsal 2): a new Searchable ships a new version of a built-in, and the
// person's sources should get it without a flag. On a copy of a real index, three Gmail sources kept the old
// built-in, so the thread-date fix never reached them.
//
//   - A source on the built-in itself (never edited) moves to the new version when the new version reads the
//     tool the same way (same fetch hash): the next run re-maps it from stored records, no API calls; the
//     server also re-maps it at once. A version that reads differently would read everything again, so it
//     waits as "Update available" for the person.
//   - A person's copy that still equals the built-in version it came from is updated in place the same way.
//   - A copy the person edited is kept. Its source shows "Update available" with what changes.

import { and, desc, eq, inArray, isNull, lte } from "drizzle-orm";
import type { SearchProfile } from "../contract.js";
import type { Db } from "../db/client.js";
import { profiles, profileVersions, sources } from "../db/schema.js";
import { newId } from "../ids.js";
import { callHash, canonicalJson, effectiveFetchHash, hashProfile } from "./hash.js";
import { settingsFor } from "../engine/run.js";

export interface BuiltinUpdate {
  /** The built-in's newest version. */
  version: number; versionId: string; builtinProfileId: string;
  /** The person's own copy differs from the built-in it came from. */
  edited: boolean;
  /** Taking it reads everything again from the tool (its fetch changed). */
  readsAgain: boolean;
  /** What changes, in plain words, one line each. */
  changes: string[];
}

const FIELD_WORDS: Record<string, string> = {
  title: "title", body: "text", occurredAt: "date", occurredEnd: "end time", updatedAt: "last changed date", createdAt: "created date",
  dueAt: "due date", url: "link", status: "status", container: "folder or channel", facets: "details", threadId: "thread",
};

/** What a newer version changes, in plain words. */
export function describeProfileChange(from: SearchProfile, to: SearchProfile): string[] {
  const a = hashProfile(from), b = hashProfile(to);
  const out: string[] = [];
  if (callHash(from) !== callHash(to)) out.push("Reads the tool in a new way, so it reads everything again");
  else if (a.fetchHash !== b.fetchHash) {
    const da = from.deletes, db = to.deletes;
    if (canonicalJson(from.account) !== canonicalJson(to.account)) out.push("Asks the tool who you are there, so your own records are known as yours");
    if (canonicalJson(da) !== canonicalJson(db)) out.push("Checks for deleted records on a new schedule");
  }
  const fa = (from.fields ?? {}) as unknown as Record<string, unknown>, fb = (to.fields ?? {}) as unknown as Record<string, unknown>;
  const changed = [...new Set([...Object.keys(fa), ...Object.keys(fb)])].filter((k) => canonicalJson(fa[k]) !== canonicalJson(fb[k]));
  if (changed.length) out.push(`Reads the ${[...new Set(changed.map((k) => FIELD_WORDS[k] ?? k))].join(", ")} differently`);
  if (canonicalJson(from.entities) !== canonicalJson(to.entities)) out.push("Changes which people and companies it links");
  if (canonicalJson(from.chunk) !== canonicalJson(to.chunk) || a.indexHash !== b.indexHash) out.push("Changes how its text is searched");
  if (from.kind !== to.kind) out.push(`Shows its records as ${to.kind} instead of ${from.kind}`);
  if (canonicalJson(from.identity) !== canonicalJson(to.identity)) out.push("Changes how it spots the same thing in two tools");
  if (!out.length && a.profileHash !== b.profileHash) out.push("Small fixes in how it reads its records");
  if (!out.length && (from.title !== to.title || canonicalJson(from.schedule) !== canonicalJson(to.schedule))) out.push("Changes its name or how often it updates");
  return out;
}

const strip = (p: SearchProfile) => canonicalJson({ ...p, author: undefined });

/**
 * The built-in version a person's copy came from. A copy equal to a shipped version came from it (and is
 * unedited); otherwise it is the newest version that existed when the copy was made.
 */
async function baseOf(db: Db, builtinProfileId: string, copy: { json: SearchProfile; copiedAt: Date }): Promise<{ v: typeof profileVersions.$inferSelect; edited: boolean } | null> {
  const all = await db.select().from(profileVersions).where(eq(profileVersions.profileId, builtinProfileId)).orderBy(desc(profileVersions.version));
  const same = all.find((v) => strip(v.json) === strip(copy.json));
  if (same) return { v: same, edited: false };
  const before = await baseByDate(db, builtinProfileId, copy.copiedAt);
  return before ? { v: before, edited: true } : null;
}

async function baseByDate(db: Db, builtinProfileId: string, copiedAt: Date) {
  const [v] = await db.select().from(profileVersions).where(and(eq(profileVersions.profileId, builtinProfileId), lte(profileVersions.createdAt, copiedAt))).orderBy(desc(profileVersions.version)).limit(1);
  if (v) return v;
  const [first] = await db.select().from(profileVersions).where(eq(profileVersions.profileId, builtinProfileId)).orderBy(profileVersions.version).limit(1);
  return first ?? null;
}

/**
 * A source moving across a cadence-only change keeps its read: its stored fetch fingerprint (which counts
 * cadence) moves to the new version's, so the next update does not start over from the first page. Left
 * alone when the source last read under something else (a setting changed since): that read is due anyway.
 */
function carriedFetch(s: { fetchHash: string | null; settings: unknown }, from: { fetchHash: string; json: SearchProfile }, to: { fetchHash: string; json: SearchProfile }): { fetchHash?: string } {
  if (!s.fetchHash || from.fetchHash === to.fetchHash) return {};
  const set = (p: SearchProfile) => settingsFor(p, (s.settings ?? {}) as Record<string, unknown>);
  const was = effectiveFetchHash(from.fetchHash, from.json, set(from.json));
  if (s.fetchHash !== was && s.fetchHash !== from.fetchHash) return {};
  return { fetchHash: effectiveFetchHash(to.fetchHash, to.json, set(to.json)) };
}

/**
 * Runs at start, right after the built-ins are written. Moves every source that can take the new built-in
 * without reading its tool again, and updates unedited copies. Returns the sources moved (the server re-maps
 * them from stored records). Idempotent.
 */
export async function applyBuiltinUpgrades(db: Db): Promise<{ moved: string[]; copiesUpdated: number }> {
  const moved: string[] = [];
  let copiesUpdated = 0;
  const builtins = await db.select({ p: profiles, v: profileVersions }).from(profiles).innerJoin(profileVersions, eq(profileVersions.id, profiles.currentVersionId)).where(isNull(profiles.userId));
  const bySlug = new Map(builtins.map((b) => [b.p.slug, b]));
  // sources on a built-in, behind its current version
  for (const b of builtins) {
    const behind = await db.select({ s: sources, v: profileVersions }).from(sources).innerJoin(profileVersions, eq(profileVersions.id, sources.profileVersionId))
      .where(eq(sources.profileId, b.p.id));
    for (const r of behind) {
      if (r.s.profileVersionId === b.v.id || r.v.version >= b.v.version) continue;
      if (callHash(r.v.json) !== callHash(b.v.json)) {
        // calls the tool differently: the person decides, unless the source never read anything. Then there
        // is nothing to keep, and the old call is often the reason (One retired HubSpot's v3 actions, 2026-12)
        if (r.s.lastSuccessAt || r.s.itemCount > 0) continue;
        await db.update(sources).set({ profileVersionId: b.v.id, fetchHash: null, status: "new", consecutiveFailures: 0, retryAt: null, lastError: null, nextRunAt: new Date() }).where(eq(sources.id, r.s.id));
        moved.push(r.s.id);
        continue;
      }
      await db.update(sources).set({ profileVersionId: b.v.id, ...carriedFetch(r.s, r.v, b.v) }).where(eq(sources.id, r.s.id));
      moved.push(r.s.id);
    }
  }
  // a person's copy of a built-in that still equals the version it came from
  const copies = await db.select({ p: profiles, v: profileVersions }).from(profiles).innerJoin(profileVersions, eq(profileVersions.id, profiles.currentVersionId));
  for (const c of copies) {
    if (!c.p.userId || c.p.origin !== "user") continue;
    const b = bySlug.get(c.p.slug);
    if (!b) continue;
    if (strip(c.v.json) === strip(b.v.json)) continue; // already the newest built-in
    const base = await baseOf(db, b.p.id, { json: c.v.json, copiedAt: c.p.createdAt });
    if (!base || base.edited) continue; // edited: kept, flagged
    if (base.v.version >= b.v.version || callHash(base.v.json) !== callHash(b.v.json)) continue;
    const json = { ...b.v.json, author: c.v.json.author ?? c.p.userId };
    const h = hashProfile(json);
    const [top] = await db.select({ version: profileVersions.version }).from(profileVersions).where(eq(profileVersions.profileId, c.p.id)).orderBy(desc(profileVersions.version)).limit(1);
    const versionId = newId("pfv");
    await db.insert(profileVersions).values({ id: versionId, profileId: c.p.id, version: (top?.version ?? c.v.version) + 1, json, ...h, createdBy: "builtin", note: `Updated with the built-in (version ${b.v.version})` });
    await db.update(profiles).set({ currentVersionId: versionId, updatedAt: new Date() }).where(eq(profiles.id, c.p.id));
    const mine = await db.select().from(sources).where(eq(sources.profileId, c.p.id));
    for (const m of mine) await db.update(sources).set({ profileVersionId: versionId, ...carriedFetch(m, c.v, { fetchHash: h.fetchHash, json }) }).where(eq(sources.id, m.id));
    moved.push(...mine.map((m) => m.id));
    copiesUpdated++;
  }
  return { moved, copiesUpdated };
}

/** A newer built-in this source does not run yet, and what it changes (null when it is current). */
export async function builtinUpdateFor(db: Db, source: { profileId: string; profileVersionId: string }): Promise<BuiltinUpdate | null> {
  const [row] = await db.select({ p: profiles, v: profileVersions }).from(profiles).innerJoin(profileVersions, eq(profileVersions.id, source.profileVersionId)).where(eq(profiles.id, source.profileId));
  if (!row) return null;
  const [b] = await db.select({ p: profiles, v: profileVersions }).from(profiles).innerJoin(profileVersions, eq(profileVersions.id, profiles.currentVersionId)).where(and(isNull(profiles.userId), eq(profiles.slug, row.p.slug)));
  if (!b) return null;
  if (!row.p.userId) {
    if (row.v.version >= b.v.version) return null;
    return { version: b.v.version, versionId: b.v.id, builtinProfileId: b.p.id, edited: false, readsAgain: callHash(row.v.json) !== callHash(b.v.json), changes: describeProfileChange(row.v.json, b.v.json) };
  }
  if (row.p.origin !== "user") return null;
  if (strip(row.v.json) === strip(b.v.json)) return null; // already the newest built-in
  const base = await baseOf(db, b.p.id, { json: row.v.json, copiedAt: row.p.createdAt });
  if (!base || base.v.version >= b.v.version) return null;
  // what the built-in changed since the copy was made (their own edits stay theirs)
  const changes = describeProfileChange(base.v.json, b.v.json);
  if (!changes.length) return null;
  return { version: b.v.version, versionId: b.v.id, builtinProfileId: b.p.id, edited: base.edited, readsAgain: callHash(row.v.json) !== callHash(b.v.json), changes };
}

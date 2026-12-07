// The keyless Acme sample (SPEC 11.4): one shared sample user (Dana Oyelaran) per
// machine, every enabled built-in profile on `sample:<platform>`, the engine on
// the fixture transport. "Try the Acme sample" points the session at that user
// and indexes the world the first time, in the demo's order (directories and
// CRM records first, then two passes so delta removals show).

import { readFileSync, writeFileSync } from "node:fs";
import { and, eq, sql } from "drizzle-orm";
import { createSampleSources, dbSchema, putSettings, runSource, SAMPLE_SETTINGS, sampleDaysBehind, vipIdsForKeys } from "@searchable/core";
import type { Db } from "@searchable/core";
import type { Deps } from "./deps.js";

const { users, sources, profileVersions, items } = dbSchema;

export const SAMPLE_USER = "usr_sample";
const ORDER = ["hubspot", "attio", "gmail", "outlook-mail", "google-calendar", "outlook-calendar", "notion", "linear", "slack", "teams", "granola"];

/**
 * The moment the indexed sample's dates are relative to (see node.ts). Read from the file beside
 * the data; a sample indexed before the file existed takes the moment Searchable first saw its oldest
 * record (within seconds of when its world was read), and the file is written so it never moves.
 * Null when there is no sample index yet.
 */
export async function readSampleAnchor(db: Db, file: string): Promise<Date | null> {
  try {
    const t = Date.parse(JSON.parse(readFileSync(file, "utf8")).at);
    if (Number.isFinite(t)) return new Date(t);
  } catch { /* no file yet */ }
  const [r] = (await db.execute(sql`select min(coalesce(first_seen_at, indexed_at)) as at from items where user_id = ${SAMPLE_USER}`)).rows as { at: Date | string | null }[];
  if (!r?.at) return null;
  const at = new Date(r.at);
  try { writeFileSync(file, `${JSON.stringify({ at: at.toISOString(), from: "first-seen" })}\n`, { mode: 0o600 }); } catch { /* read-only home: the anchor is still used for this run */ }
  return at;
}

let bootstrapping: Promise<void> | null = null;
let moving: Promise<number> | null = null;

/** The sample's fixture sources in the order the world is read (directories and CRM records first). */
async function sampleSourceRows(deps: Deps, userId: string) {
  const rows = await deps.db.select({ s: sources, v: profileVersions }).from(sources).innerJoin(profileVersions, eq(profileVersions.id, sources.profileVersionId)).where(and(eq(sources.userId, userId), eq(sources.mode, "fixture")));
  const rank = (r: (typeof rows)[number]) => (r.v.json.entities?.directory ? 0 : r.v.json.entities?.is ? 1 : 2) * 100 + Math.max(0, ORDER.indexOf(r.s.platform));
  return rows.sort((a, b) => rank(a) - rank(b) || a.v.json.id.localeCompare(b.v.json.id));
}

/** Two passes over every sample source, like the first index: a full read, then the delta pass so removals show. */
async function readWorld(deps: Deps, ids: string[], o: { full: boolean; quiet: boolean }): Promise<void> {
  for (const pass of [1, 2]) for (const id of ids) await runSource(deps.ctx, id, { trigger: pass === 1 ? (o.full ? "reindex" : "first") : "schedule", full: pass === 1 && o.full, quiet: o.quiet });
}

/**
 * Keeps the Acme sample on today's calendar (a forker leaves it running for days). When the sample's
 * anchor is a day or more behind, the anchor moves forward by whole days and every sample source reads
 * the world again at once, so a meeting and its notes, a thread and its replies, move together. These
 * passes write no change rows: nothing changed at a source. Merges and other answers stay (item ids do
 * not change). Returns the days moved (0 when already current or there is no sample index).
 */
export async function keepSampleCurrent(deps: Deps): Promise<number> {
  if (moving || bootstrapping || !deps.anchorSample || !deps.sampleAnchor) return 0;
  const anchor = deps.sampleAnchor();
  const days = sampleDaysBehind(anchor, deps.ctx.now());
  if (days < 1) return 0;
  moving = (async () => {
    const [{ n } = { n: 0 }] = await deps.db.select({ n: sql<number>`count(*)::int` }).from(items).where(eq(items.userId, SAMPLE_USER));
    if (!n) return 0;
    const rows = await sampleSourceRows(deps, SAMPLE_USER);
    if (!rows.length) return 0;
    const release = deps.scheduler.hold(rows.map((r) => r.s.id));
    try {
      deps.anchorSample!(new Date(anchor.getTime() + days * 86_400_000));
      await readWorld(deps, rows.map((r) => r.s.id), { full: true, quiet: true });
      await deps.scheduler.runWorkers(SAMPLE_USER, { match: true });
      deps.scheduler.markDirty(SAMPLE_USER);
      deps.log?.(`[search] the Acme sample moved ${days} day${days === 1 ? "" : "s"} forward to today`);
      return days;
    } finally { release(); }
  })().finally(() => { moving = null; });
  return moving;
}

export async function ensureSampleUser(deps: Deps): Promise<string> {
  await deps.db.insert(users).values({ id: SAMPLE_USER, name: "Dana Oyelaran", email: "dana@acme.com", isSample: true }).onConflictDoNothing();
  return SAMPLE_USER;
}

/** Makes the sample sources and, the first time, indexes the whole world before answering. Idempotent. */
export async function bootstrapSample(deps: Deps): Promise<void> {
  if (bootstrapping) return bootstrapping;
  bootstrapping = (async () => {
    const userId = await ensureSampleUser(deps);
    const [{ n } = { n: 0 }] = await deps.db.select({ n: sql<number>`count(*)::int` }).from(items).where(eq(items.userId, userId));
    // a fresh sample index: its dates count from now, and that moment is kept (node.ts)
    if (n === 0) deps.anchorSample?.(new Date());
    await createSampleSources(deps.db, userId, { connections: deps.sample().world.connections });
    if (n > 0) return;
    await putSettings(deps.db, userId, { ...SAMPLE_SETTINGS });
    const rows = await sampleSourceRows(deps, userId);
    const release = deps.scheduler.hold(rows.map((r) => r.s.id));
    try {
      await readWorld(deps, rows.map((r) => r.s.id), { full: false, quiet: false });
      const world = deps.sample().world;
      await putSettings(deps.db, userId, { vipEntityIds: await vipIdsForKeys(deps.ctx, userId, world.vipKeys) });
      await deps.scheduler.runWorkers(userId, { match: true });
      deps.scheduler.markDirty(userId);
    } finally {
      release();
    }
  })().finally(() => { bootstrapping = null; });
  await bootstrapping;
  // a sample indexed days ago comes back on today's calendar before the person sees it
  await keepSampleCurrent(deps);
}

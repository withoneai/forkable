// The owner as one known person (B16): every address the index can prove is theirs, folded into the one
// self record, and the lookups that read it (`ownerIdentity`, `from: "me"`). Plus the repairs an existing
// index needs once (service senders that took someone's name, text-less records): idempotent, safe to run
// at every start.

import { and, eq, isNull, sql } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";
import type { Db, Tx } from "../db/client.js";
import { entities, selfAddresses, users } from "../db/schema.js";
import { isServiceSender, serviceSenderName } from "../consolidate/people.js";
import { recordLink, strongKeys, vetoedKeys } from "../consolidate/links.js";
import { lockEntityWrites, markSelf, PARTICIPANT_ROLES, recountEntities, unplus } from "./resolve.js";
import { dropVocab } from "../search/vocab.js";
import { retireStaleMatches } from "./match.js";
import { isFreeMail } from "../decode/address.js";
import { repairSlackMentions } from "./mentions.js";

export { likeEscape } from "../like.js";

export interface OwnerIdentity {
  /** The one self person, or null before any source named the owner. */
  entityId: string | null;
  /** The One account's name, else the self record's. */
  name: string | null;
  /** Every address proven to be the owner's, lowercased, the One account's first. */
  addresses: string[];
}

/** Who the signed-in person is in their own index: the name and addresses `from: "me"` and `with: "me"` read. */
export async function ownerIdentity(ctx: Pick<EngineCtx, "db">, userId: string): Promise<OwnerIdentity> {
  const [u] = await ctx.db.select({ email: users.email, name: users.name }).from(users).where(eq(users.id, userId));
  const [self] = await ctx.db.select({ id: entities.id, name: entities.name }).from(entities)
    .where(and(eq(entities.userId, userId), eq(entities.isSelf, true), eq(entities.type, "person"), isNull(entities.mergedIntoId))).limit(1);
  const r = (await ctx.db.execute(sql`select lower(value) as v from self_addresses where user_id = ${userId} and kind = 'email'
    union select lower(substr(k.key, 7)) from entity_keys k join entities e on e.id = k.entity_id
      where k.user_id = ${userId} and e.user_id = ${userId} and e.is_self and e.merged_into_id is null and k.key like 'email:%'`)).rows as { v: string }[];
  const first = u?.email?.toLowerCase();
  const addresses = [...new Set([...(first ? [first] : []), ...r.map((x) => x.v).sort()])];
  return { entityId: self?.id ?? null, name: u?.name ?? self?.name ?? null, addresses };
}

/**
 * Addresses the index can prove are the owner's, beyond what each account call already stored:
 * - the One account's own email;
 * - a calendar attendee marked `self` on a calendar whose id is already a proven address (on a colleague's
 *   shared calendar `self` is the colleague, so that alone proves nothing);
 * - a plus address of a proven one ("jo+news@acme.com" lands in jo@acme.com's mailbox).
 * A name alone never proves anything.
 */
export async function provenSelfAddresses(db: Db | Tx, userId: string): Promise<Set<string>> {
  const known = new Set(((await db.execute(sql`select lower(value) as v from self_addresses where user_id = ${userId} and kind = 'email'`)).rows as { v: string }[]).map((x) => x.v));
  const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
  if (u?.email) known.add(u.email.toLowerCase());
  for (let pass = 0; pass < 3; pass++) {
    const before = known.size;
    if (known.size) {
      const cal = (await db.execute(sql`select distinct lower(a->>'email') as v from items i, jsonb_array_elements(case when jsonb_typeof(i.facets->'attendees') = 'array' then i.facets->'attendees' else '[]'::jsonb end) a
        where i.user_id = ${userId} and i.kind = 'event' and i.deleted_at is null and (a->>'self') = 'true' and a->>'email' is not null
          and lower(i.facets->>'calendar') in (${sql.join([...known].map((x) => sql`${x}`), sql`, `)})`)).rows as { v: string }[];
      for (const c of cal) if (c.v.includes("@")) known.add(c.v);
    }
    if (known.size === before) break;
  }
  // plus addresses of a proven address, as the index has them
  const bases = [...known].filter((x) => !x.split("@")[0]!.includes("+"));
  if (bases.length) {
    const plus = (await db.execute(sql`select distinct substr(key, 7) as v from entity_keys where user_id = ${userId} and key like 'email:%+%@%'`)).rows as { v: string }[];
    for (const p of plus) if (known.has(unplus(p.v))) known.add(p.v.toLowerCase());
  }
  return known;
}

/**
 * Makes the owner one known person on an index that already holds them as several (B16): stores every proven
 * address as the owner's, then folds the people keyed by them into the one self record. A pair a person said
 * are not the same stays apart. Idempotent. Returns how many records were folded and addresses added.
 */
export async function repairSelf(ctx: Pick<EngineCtx, "db">, userId: string): Promise<{ added: number; merged: number }> {
  const db = ctx.db;
  const proven = await provenSelfAddresses(db, userId);
  if (!proven.size) return { added: 0, merged: 0 };
  let added = 0, merged = 0;
  await db.transaction(async (tx) => {
    await lockEntityWrites(tx, userId);
    for (const v of proven) {
      const r = await tx.insert(selfAddresses).values({ userId, kind: "email", value: v, sourceId: null }).onConflictDoNothing();
      added += r.rowCount ?? 0;
    }
    // what a person said is not them stays out: drop those keys before markSelf folds by key
    const [self] = await tx.select().from(entities).where(and(eq(entities.userId, userId), eq(entities.isSelf, true), eq(entities.type, "person"), isNull(entities.mergedIntoId))).limit(1);
    const emails = new Set<string>();
    if (self) {
      const selfKeys = await strongKeys(tx, self.id);
      for (const v of proven) {
        const owners = (await tx.execute(sql`select e.id from entity_keys k join entities e on e.id = k.entity_id where k.user_id = ${userId} and k.key = ${"email:" + v} and e.merged_into_id is null and e.type = 'person' and e.id <> ${self.id}`)).rows as { id: string }[];
        let vetoed = false;
        for (const o of owners) if (await vetoedKeys(tx, userId, selfKeys, await strongKeys(tx, o.id))) vetoed = true;
        if (!vetoed) emails.add(v);
        for (const o of owners) if (!vetoed) {
          merged++;
          await recordLink(tx, { userId, subject: "entity", a: self.id, b: o.id, rule: "self_address", detail: `An address you own (${v})`, key: `email:${v}`, confidence: 1, status: "auto", decidedBy: "rule" });
        }
      }
    } else for (const v of proven) emails.add(v);
    if (emails.size) await markSelf(tx, userId, { emails, exts: new Set() });
  });
  if (merged) { dropVocab(userId); await recountEntities(db, userId); }
  return { added, merged };
}

/**
 * Service senders on an existing index (B16): a booking service's noreply named after whoever booked first
 * ("Acme Corp" for noreply@calendly.com), and shown as the organizer of meetings it only carried. Renames
 * each to its service and removes its participant links (organizer, attendee, owner, author) and those of
 * its service's company on the same items. Idempotent.
 */
export async function repairServiceSenders(ctx: Pick<EngineCtx, "db">, userId: string): Promise<{ renamed: number; unlinked: number }> {
  const db = ctx.db;
  const rows = (await db.execute(sql`select e.id, e.name, e.attributes, array_agg(substr(k.key, 7)) as emails from entities e join entity_keys k on k.entity_id = e.id
    where e.user_id = ${userId} and e.type = 'person' and e.merged_into_id is null and not e.is_self and k.key like 'email:%'
    group by e.id`)).rows as { id: string; name: string; attributes: Record<string, unknown> | null; emails: string[] }[];
  const services = rows.filter((r) => r.emails.length > 0 && r.emails.every(isServiceSender));
  let renamed = 0, unlinked = 0;
  if (!services.length) return { renamed, unlinked };
  await db.transaction(async (tx) => {
    await lockEntityWrites(tx, userId);
    for (const s of services) {
      const name = serviceSenderName(s.emails[0]!);
      if (s.name !== name || !(s.attributes as { service?: boolean } | null)?.service) {
        await tx.update(entities).set({ name, attributes: { ...(s.attributes ?? {}), mailbox: true, service: true } }).where(eq(entities.id, s.id));
        renamed++;
      }
      const roles = [...PARTICIPANT_ROLES];
      const items = (await tx.execute(sql`select item_id from entity_links where entity_id = ${s.id} and role in (${sql.join(roles.map((r) => sql`${r}`), sql`, `)})`)).rows as { item_id: string }[];
      if (!items.length) continue;
      const del = await tx.execute(sql`delete from entity_links where entity_id = ${s.id} and role in (${sql.join(roles.map((r) => sql`${r}`), sql`, `)})`);
      unlinked += del.rowCount ?? 0;
      // the service's company came in on the same address: its participant links on those items go too
      const domains = [...new Set(s.emails.map((e) => e.split("@")[1]!).filter(Boolean))];
      await tx.execute(sql`delete from entity_links l using entities c where l.entity_id = c.id and c.type = 'company' and c.user_id = ${userId}
        and c.domain in (${sql.join(domains.map((d) => sql`${d}`), sql`, `)}) and l.role in (${sql.join(roles.map((r) => sql`${r}`), sql`, `)})
        and l.item_id in (${sql.join(items.map((i) => sql`${i.item_id}`), sql`, `)})`);
    }
  });
  if (renamed || unlinked) { dropVocab(userId); await recountEntities(db, userId); }
  return { renamed, unlinked };
}


/**
 * A person's company by their address on an existing index (round 2, B16.1): a record's company field once
 * won over the address, so a colleague at the person's own domain could read "at <a surname>" and someone at a
 * company's domain "at <another company>". Clears the company of people whose address is at one of the
 * person's own domains, and moves people whose address is at a known company's domain onto that company.
 * Idempotent: a second pass finds nothing to change.
 */
export async function repairCompanies(ctx: Pick<EngineCtx, "db">, userId: string): Promise<{ cleared: number; moved: number }> {
  const db = ctx.db;
  const own = ((await db.execute(sql`select distinct lower(value) as d from self_addresses where user_id = ${userId} and kind = 'domain'`)).rows as { d: string }[])
    .map((r) => r.d).filter((d) => d && !isFreeMail(d));
  let cleared = 0, moved = 0;
  await db.transaction(async (tx) => {
    await lockEntityWrites(tx, userId);
    if (own.length) {
      const r = await tx.execute(sql`update entities p set company_id = null where p.user_id = ${userId} and p.type = 'person' and p.merged_into_id is null
        and not p.is_self and p.company_id is not null and lower(split_part(p.primary_email, '@', 2)) in (${sql.join(own.map((d) => sql`${d}`), sql`, `)})`);
      cleared = r.rowCount ?? 0;
    }
    // the company that holds the address's domain, when the person points at another one (a company's own
    // domain only: never free mail, never one of the person's own domains, never a person left with none)
    const domains = ((await tx.execute(sql`select distinct lower(split_part(p.primary_email, '@', 2)) as d from entities p join entities pc on pc.id = p.company_id
      where p.user_id = ${userId} and p.type = 'person' and p.merged_into_id is null and not p.is_self and p.primary_email like '%@%'
        and lower(coalesce(pc.domain, '')) <> lower(split_part(p.primary_email, '@', 2))`)).rows as { d: string }[])
      .map((r) => r.d).filter((d) => d && !isFreeMail(d) && !own.includes(d));
    for (let i = 0; i < domains.length; i += 500) {
      const part = domains.slice(i, i + 500);
      const r = await tx.execute(sql`update entities p set company_id = c.id
        from entity_keys k join entities c on c.id = k.entity_id
        where p.user_id = ${userId} and p.type = 'person' and p.merged_into_id is null and not p.is_self and p.company_id is not null
          and lower(split_part(p.primary_email, '@', 2)) in (${sql.join(part.map((d) => sql`${d}`), sql`, `)})
          and k.key = 'domain:' || lower(split_part(p.primary_email, '@', 2)) and c.user_id = ${userId} and c.type = 'company' and c.merged_into_id is null
          and lower(coalesce(c.domain, '')) = lower(split_part(p.primary_email, '@', 2)) and p.company_id <> c.id`);
      moved += r.rowCount ?? 0;
    }
  });
  if (cleared || moved) { dropVocab(userId); await recountEntities(db, userId); }
  return { cleared, moved };
}

/**
 * The repairs an index made before these rules needs once (B16): the owner as one person, and service senders
 * renamed and taken off meetings. Each is idempotent and stores its own result, so a stop half way resumes on
 * the next start; run in the background at start.
 */
export async function repairIndex(ctx: Pick<EngineCtx, "db">, userId: string): Promise<{ self: { added: number; merged: number }; services: { renamed: number; unlinked: number }; staleMatches: number; companies: { cleared: number; moved: number }; ownerName: boolean; mentions: number }> {
  const self = await repairSelf(ctx, userId);
  const ownerName = await repairOwnerName(ctx, userId);
  const services = await repairServiceSenders(ctx, userId);
  const staleMatches = await retireStaleMatches(ctx.db, userId);
  const companies = await repairCompanies(ctx, userId);
  const mentions = await repairSlackMentions(ctx.db, userId);
  return { self, services, staleMatches, companies, ownerName, mentions };
}

/**
 * The owner by one name everywhere (round 3, I2): the self record takes the One account's name, the one
 * `ownerIdentity` and the sources list use, so rows never say "Dana Oyelaran (Dana)" beside "Dana Oyelaran".
 * Idempotent; true when it renamed.
 */
export async function repairOwnerName(ctx: Pick<EngineCtx, "db">, userId: string): Promise<boolean> {
  const [u] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  const name = u?.name?.trim();
  if (!name) return false;
  const r = await ctx.db.execute(sql`update entities set name = ${name} where user_id = ${userId} and is_self and type = 'person' and merged_into_id is null and name <> ${name}`);
  if (!r.rowCount) return false;
  dropVocab(userId);
  return true;
}

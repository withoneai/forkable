// Deterministic entity resolution inside a run (SPEC 8.1): people by email, companies by
// registrable domain (free mail and the user's own domains excluded), CRM `is` records,
// external directory ids, self across connections, name-only refs flagged for matching.

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { NormalizedItem, ResolvedRef, ResolvedIs } from "../contract.js";
import type { Tx } from "../db/client.js";
import { entities, entityKeys, entityLinks } from "../db/schema.js";
import { decodeDomain, isFreeMail, nameFromEmail } from "../decode/address.js";
import { newId } from "../ids.js";
import { dropVocab } from "../search/vocab.js";
import { isRoleAddress, isServiceSender, mailboxKey, serviceSenderName } from "../consolidate/people.js";
import { recordLink, strongKeys, vetoedKeys } from "../consolidate/links.js";

export interface ResolveEnv {
  userId: string;
  sourceId: string;
  platform: string;
  selfEmails: Set<string>;
  selfDomains: Set<string>;
  selfExts?: Set<string>;
  ignoreDomains: Set<string>;
  now: Date;
}

type Entity = typeof entities.$inferSelect;

export function normName(n: string): string {
  return n.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 .'-]/g, " ").replace(/\s+/g, " ").trim();
}

/** A company name that names the company of a domain ("Globex Corporation" for globex.com), not another one. */
export function sameCompanyName(name: string, domain: string): boolean {
  const root = normName(companyNameFromDomain(domain)).replace(/\s+/g, "");
  const n = normName(name).replace(/\s+/g, "");
  return !!root && !!n && (n.includes(root) || root.includes(n));
}

async function isSelfEntity(tx: Tx, id: string): Promise<boolean> {
  const r = (await tx.execute(sql`select is_self from entities where id = ${id}`)).rows[0] as { is_self: boolean } | undefined;
  return !!r?.is_self;
}

function companyNameFromDomain(domain: string): string {
  const label = domain.split(".")[0] ?? domain;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** "jo+news@acme.com" is delivered to "jo@acme.com": the same mailbox. */
export function unplus(email: string): string {
  const [local = "", domain = ""] = email.toLowerCase().split("@");
  const base = local.split("+")[0]!;
  return base && domain && base !== local ? `${base}@${domain}` : email.toLowerCase();
}

/** Roles that say a person took part in or ran something (a meeting's organizer, a task's owner): a service sender never holds one. */
export const PARTICIPANT_ROLES = new Set(["organizer", "attendee", "owner", "assignee", "author"]);

function extKey(id: string): string {
  return `ext:${id.toLowerCase()}`;
}

async function byKeys(tx: Tx, userId: string, keys: string[]): Promise<Entity[]> {
  if (!keys.length) return [];
  const rows = await tx
    .select({ e: entities })
    .from(entityKeys)
    .innerJoin(entities, eq(entities.id, entityKeys.entityId))
    .where(and(eq(entityKeys.userId, userId), inArray(entityKeys.key, keys)));
  const seen = new Map<string, Entity>();
  for (const r of rows) seen.set(r.e.id, r.e);
  return [...seen.values()];
}

async function live(tx: Tx, e: Entity): Promise<Entity> {
  let cur = e;
  for (let i = 0; i < 8 && cur.mergedIntoId; i++) {
    const [n] = await tx.select().from(entities).where(eq(entities.id, cur.mergedIntoId));
    if (!n) break;
    cur = n;
  }
  return cur;
}

async function addKeys(tx: Tx, userId: string, entityId: string, keys: string[], sourceId: string | null): Promise<void> {
  for (const key of new Set(keys)) {
    if (key.startsWith("name:")) {
      const [has] = await tx.select({ k: entityKeys.key }).from(entityKeys).where(and(eq(entityKeys.entityId, entityId), eq(entityKeys.key, key))).limit(1);
      if (!has) await tx.insert(entityKeys).values({ entityId, userId, key, sourceId });
    } else {
      await tx.insert(entityKeys).values({ entityId, userId, key, sourceId }).onConflictDoNothing();
    }
  }
}

/** Moves keys and links of `mergeId` onto `keepId`; reversible (snapshot kept on the merged row). */
export async function mergeInto(tx: Tx, userId: string, keepId: string, mergeId: string): Promise<void> {
  if (keepId === mergeId) return;
  const [keep] = await tx.select().from(entities).where(eq(entities.id, keepId));
  const [gone] = await tx.select().from(entities).where(eq(entities.id, mergeId));
  if (!keep || !gone) return;
  const keys = await tx.select().from(entityKeys).where(eq(entityKeys.entityId, mergeId));
  const links = await tx.select().from(entityLinks).where(eq(entityLinks.entityId, mergeId));
  await tx.update(entityKeys).set({ entityId: keepId }).where(eq(entityKeys.entityId, mergeId));
  for (const l of links) await tx.insert(entityLinks).values({ ...l, entityId: keepId }).onConflictDoNothing();
  await tx.delete(entityLinks).where(eq(entityLinks.entityId, mergeId));
  const movedPeople = (await tx.select({ id: entities.id }).from(entities).where(and(eq(entities.userId, userId), eq(entities.companyId, mergeId)))).map((r) => r.id);
  await tx.update(entities).set({ companyId: keepId }).where(and(eq(entities.userId, userId), eq(entities.companyId, mergeId)));
  await tx.update(entities).set({
    mergedIntoId: keepId,
    attributes: { ...(gone.attributes ?? {}), mergedKeys: keys.map((k) => k.key), mergedLinks: links.map((l) => [l.itemId, l.role, l.sourceId]), ...(movedPeople.length ? { mergedPeople: movedPeople } : {}), keptName: keep.name },
  }).where(eq(entities.id, mergeId));
  await tx.update(entities).set({
    name: keep.isSelf ? keep.name : betterName(keep.name, gone.name),
    primaryEmail: keep.primaryEmail ?? gone.primaryEmail,
    domain: keep.domain ?? gone.domain,
    title: keep.title ?? gone.title,
    companyId: keep.companyId ?? gone.companyId,
    isSelf: keep.isSelf || gone.isSelf,
    firstSeenAt: keep.firstSeenAt < gone.firstSeenAt ? keep.firstSeenAt : gone.firstSeenAt,
  }).where(eq(entities.id, keepId));
}

/** A real full name beats an email-derived or initial-only one. */
export function betterName(a: string, b: string): string {
  const score = (n: string) => (n.includes("@") ? 0 : 1) + (/\s/.test(n) ? 1 : 0) + (/\b[A-Za-z]\.$/.test(n) || /\b[A-Za-z]\.\s/.test(n) ? -1 : 0) + Math.min(n.length, 40) / 100;
  const sa = score(a), sb = score(b);
  // a tie goes to a fixed order, never to whichever record was read first (merge rehearsal 3: a name-only
  // person with two equally good names showed a different one depending on arrival order)
  return sb > sa || (sb === sa && b < a) ? b : a;
}

interface Want {
  type: "person" | "company";
  keys: string[];             // strong keys (email:, domain:, ext:)
  nameKey?: string;
  name?: string;
  email?: string;
  domain?: string;
  title?: string;
  /** An https picture from a record that is this person or company; a newer one replaces an older one. */
  avatarUrl?: string;
  self?: boolean;
  nameOnly?: boolean;
  /** A shared inbox (info@, noreply@, a rotating reply address): keeps its first name, never merges by name. */
  mailbox?: boolean;
  /** A service's own sender (isServiceSender): always goes by the service's name. */
  service?: boolean;
  /** The item that brought these keys, kept on the merge link as evidence. */
  itemId?: string;
}

async function upsertEntity(tx: Tx, env: ResolveEnv, w: Want): Promise<string | null> {
  let found: Entity[] = [];
  if (w.self) {
    const [s] = await tx.select().from(entities).where(and(eq(entities.userId, env.userId), eq(entities.isSelf, true), eq(entities.type, "person"), isNull(entities.mergedIntoId))).limit(1);
    if (s) found = [s];
  }
  if (!found.length && w.keys.length) found = await Promise.all((await byKeys(tx, env.userId, w.keys)).map((e) => live(tx, e)));
  if (!found.length && w.nameOnly && w.nameKey) {
    // reuse a name-only entity with the same name (never an entity that has an email)
    const rows = await tx.select({ e: entities }).from(entityKeys).innerJoin(entities, eq(entities.id, entityKeys.entityId))
      .where(and(eq(entityKeys.userId, env.userId), eq(entityKeys.key, w.nameKey), isNull(entities.primaryEmail), isNull(entities.mergedIntoId), eq(entities.type, w.type)));
    if (rows[0]) found = [rows[0].e];
  }
  const unique = [...new Map(found.map((e) => [e.id, e])).values()].filter((e) => e.type === w.type);
  let id: string;
  if (unique.length === 0) {
    if (!w.name && !w.email && !w.domain) return null;
    // the owner goes by one name everywhere: their One account's, when it has one (round 3, I2)
    if (w.self) {
      const own = ((await tx.execute(sql`select name from users where id = ${env.userId}`)).rows[0] as { name: string | null } | undefined)?.name?.trim();
      if (own) w.name = own;
    }
    id = newId("ent");
    await tx.insert(entities).values({
      id, userId: env.userId, type: w.type,
      name: w.name ?? (w.email ? nameFromEmail(w.email) : w.domain ? companyNameFromDomain(w.domain) : "Unknown"),
      primaryEmail: w.email ?? null, domain: w.domain ?? null, title: w.title ?? null, avatarUrl: w.avatarUrl ?? null, isSelf: !!w.self,
      firstSeenAt: env.now, lastSeenAt: env.now, ...(w.mailbox ? { attributes: { mailbox: true, ...(w.service ? { service: true } : {}) } } : {}),
    });
  } else {
    unique.sort((a, b) => +a.firstSeenAt - +b.firstSeenAt || a.id.localeCompare(b.id));
    id = unique[0]!.id;
    for (const other of unique.slice(1)) {
      // one record names two known people by their keys: one human, unless a person said they are not
      const ka = await strongKeys(tx, id), kb = await strongKeys(tx, other.id);
      if (await vetoedKeys(tx, env.userId, ka, kb)) { w.keys = w.keys.filter((k) => !kb.includes(k)); continue; }
      const shared = w.keys.find((k) => kb.includes(k)) ?? kb[0];
      await mergeInto(tx, env.userId, id, other.id);
      await recordLink(tx, { userId: env.userId, subject: "entity", a: id, b: other.id, rule: shared?.startsWith("email:") ? "email" : "ext_id",
        detail: shared?.startsWith("email:") ? `One record lists both addresses (${shared.slice(6)})` : "One record links both", key: shared,
        evidence: w.itemId ? [w.itemId] : undefined, confidence: 1, status: "auto", decidedBy: "rule", extra: { merged: other.id, kept: id } });
    }
    const [cur] = await tx.select().from(entities).where(eq(entities.id, id));
    if (cur) {
      const isMailbox = !!(cur.attributes as { mailbox?: boolean } | null)?.mailbox;
      // the owner keeps the one name they go by (round 3, I2); a mail's display name never renames them
      const name = cur.isSelf ? cur.name : w.service && w.name ? w.name : isMailbox ? cur.name : w.name ? betterName(cur.name, w.name) : cur.name;
      await tx.update(entities).set({
        name, primaryEmail: cur.primaryEmail ?? w.email ?? null, domain: cur.domain ?? w.domain ?? null,
        title: w.title ?? cur.title, avatarUrl: w.avatarUrl ?? cur.avatarUrl, isSelf: cur.isSelf || !!w.self, lastSeenAt: env.now,
      }).where(eq(entities.id, id));
    }
  }
  await addKeys(tx, env.userId, id, [...w.keys, ...(w.nameKey ? [w.nameKey] : [])], env.sourceId);
  return id;
}

function companyDomainFor(email: string | undefined, env: ResolveEnv): string | undefined {
  if (!email) return undefined;
  const d = decodeDomain(email);
  if (!d || isFreeMail(d) || env.selfDomains.has(d) || env.ignoreDomains.has(d)) return undefined;
  return d;
}

async function ensureCompany(tx: Tx, env: ResolveEnv, domain: string | undefined, name?: string): Promise<string | null> {
  if (!domain && !name) return null;
  if (domain && (isFreeMail(domain) || env.selfDomains.has(domain) || env.ignoreDomains.has(domain))) return null;
  return upsertEntity(tx, env, {
    type: "company", keys: domain ? [`domain:${domain}`] : [], nameKey: name ? `name:${normName(name)}` : undefined,
    name: name ?? (domain ? companyNameFromDomain(domain) : undefined), domain, nameOnly: !domain,
  });
}

async function resolvePerson(tx: Tx, env: ResolveEnv, r: { email?: string; emails?: string[]; name?: string; externalId?: string; title?: string; avatarUrl?: string }, itemId?: string): Promise<string | null> {
  let email = r.email?.toLowerCase();
  let all = [...new Set([...(email ? [email] : []), ...(r.emails ?? []).map((e) => e.toLowerCase())])];
  const self = all.some((e) => env.selfEmails.has(e) || env.selfEmails.has(unplus(e))) || (!!r.externalId && !!env.selfExts?.has(r.externalId.toLowerCase()));
  // a service's own sender writes in other people's names: it goes by the service's name, never theirs
  const service = !self && all.length > 0 && all.every(isServiceSender);
  const name = service ? serviceSenderName(all[0]!) : r.name?.replace(/\s+/g, " ").trim() || undefined;
  // a shared inbox is never part of a person: a record that lists one beside a person's own address keeps only the person's
  let mailbox = false;
  let extra: string[] = [];
  if (!self) {
    const personal = all.filter((e) => !isRoleAddress(e));
    if (personal.length) {
      all = personal;
      if (email && !personal.includes(email)) email = personal[0];
    } else if (all.length) {
      mailbox = true;
      // reply addresses that change per message fold into one inbox per sender name
      const mk = all.map((e) => mailboxKey(e, name)).filter((x): x is string => !!x);
      if (mk.length) { extra = [...new Set(mk)]; all = all.filter((e) => !mailboxKey(e, name)); }
    }
  }
  // every address is a key, so two records sharing one become one person (upsertEntity merges what the keys find)
  const keys = [...all.map((e) => `email:${e}`), ...extra, ...(r.externalId ? [extKey(r.externalId)] : [])];
  if (!keys.length && !name) return null;
  const id = await upsertEntity(tx, env, {
    type: "person", keys, nameKey: name && !mailbox ? `name:${normName(name)}` : undefined, name, email, title: mailbox ? undefined : r.title, avatarUrl: mailbox ? undefined : r.avatarUrl, self, nameOnly: keys.length === 0, mailbox, service, itemId,
  });
  if (id && email && !self) {
    const domain = companyDomainFor(email, env);
    if (domain) {
      const cid = await ensureCompany(tx, env, domain);
      if (cid) await tx.update(entities).set({ companyId: cid }).where(and(eq(entities.id, id), isNull(entities.companyId)));
    }
  }
  return id;
}

async function link(tx: Tx, itemId: string, entityId: string | null, role: string, sourceId: string): Promise<void> {
  if (!entityId) return;
  await tx.insert(entityLinks).values({ itemId, entityId, role, sourceId }).onConflictDoNothing();
}

/** Resolves an item's `is` and refs into entities and links. Returns the entity ids touched. */
export async function resolveItemEntities(tx: Tx, env: ResolveEnv, itemId: string, n: NormalizedItem): Promise<string[]> {
  const touched = new Set<string>();
  const is: ResolvedIs | null = n.is;
  if (is) {
    if (is.type === "person") {
      const id = await resolvePerson(tx, env, { email: is.email, emails: is.emails, name: is.name, externalId: is.externalId, title: is.title, avatarUrl: is.avatarUrl }, itemId);
      if (id) {
        touched.add(id); await link(tx, itemId, id, "is", env.sourceId);
        if ((is.companyName || is.domain) && !(await isSelfEntity(tx, id))) {
          // the address decides (round 2, B16.1): a colleague at the person's own domain gets no company from a
          // record's company field, and an address at a company's domain keeps that company, its name only
          // taken when it names the same company
          const mailDomain = is.email ? decodeDomain(is.email) : undefined;
          const own = !is.domain && !!mailDomain && env.selfDomains.has(mailDomain);
          const byMail = is.domain ? undefined : companyDomainFor(is.email, env);
          const nameFits = !!is.companyName && (!byMail || sameCompanyName(is.companyName, byMail));
          const cid = own ? null : await ensureCompany(tx, env, is.domain ?? byMail, is.domain || nameFits ? is.companyName : undefined);
          if (cid) { touched.add(cid); await tx.update(entities).set({ companyId: cid }).where(eq(entities.id, id)); await link(tx, itemId, cid, "about", env.sourceId); }
        }
      }
    } else {
      const domain = is.domain ?? (is.email ? decodeDomain(is.email) : undefined);
      const id = await upsertEntity(tx, env, {
        type: "company", keys: [...(domain ? [`domain:${domain}`] : []), ...(is.externalId ? [extKey(is.externalId)] : [])],
        nameKey: is.name ? `name:${normName(is.name)}` : undefined, name: is.name, domain, nameOnly: !domain && !is.externalId,
      });
      if (id) { touched.add(id); await link(tx, itemId, id, "is", env.sourceId); }
    }
  }
  for (const r of n.refs as ResolvedRef[]) {
    if (r.type === "person") {
      // a booking service's noreply as a meeting's organizer only carried the invite: no person, no company
      if (r.email && PARTICIPANT_ROLES.has(r.role) && isServiceSender(r.email)) continue;
      const id = await resolvePerson(tx, env, r, itemId);
      if (!id) continue;
      touched.add(id);
      await link(tx, itemId, id, r.role, env.sourceId);
      const domain = companyDomainFor(r.email, env);
      if (domain) {
        const cid = await ensureCompany(tx, env, domain);
        if (cid) { touched.add(cid); await link(tx, itemId, cid, r.role, env.sourceId); }
      }
    } else {
      // a company named only by its tool id (an Attio deal's associated company): the record with that id, when Searchable has it
      const ref = r as ResolvedRef & { externalId?: string };
      let cid: string | null = null;
      if (ref.externalId) {
        const found = (await Promise.all((await byKeys(tx, env.userId, [extKey(ref.externalId)])).map((e) => live(tx, e)))).find((e) => e.type === "company");
        cid = found?.id ?? null;
      }
      if (!cid) cid = await ensureCompany(tx, env, r.domain ?? (r.email ? decodeDomain(r.email) : undefined), r.name);
      if (cid) { touched.add(cid); await link(tx, itemId, cid, r.role, env.sourceId); }
    }
  }
  return [...touched];
}

/**
 * Folds entities keyed by the user's own addresses (email: and ext: keys) into the one self
 * person. Needed when self_addresses grows after those people were created (SPEC 8.1 rule 5).
 * Returns true when anything changed.
 */
export async function markSelf(tx: Tx, userId: string, self: { emails: Set<string>; exts: Set<string> }): Promise<boolean> {
  const keys = [...[...self.emails].map((e) => `email:${e}`), ...[...self.exts].map((x) => extKey(x))];
  if (!keys.length) return false;
  const found = await Promise.all((await byKeys(tx, userId, keys)).map((e) => live(tx, e)));
  const people = [...new Map(found.filter((e) => e.type === "person").map((e) => [e.id, e])).values()];
  const [existing] = await tx.select().from(entities).where(and(eq(entities.userId, userId), eq(entities.isSelf, true), eq(entities.type, "person"), isNull(entities.mergedIntoId))).limit(1);
  const all = existing ? [existing, ...people.filter((p) => p.id !== existing.id)] : people;
  if (!all.length || (all.length === 1 && all[0]!.isSelf)) return false;
  all.sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || +a.firstSeenAt - +b.firstSeenAt);
  const keep = all[0]!;
  if (!keep.isSelf) await tx.update(entities).set({ isSelf: true }).where(eq(entities.id, keep.id));
  for (const other of all.slice(1)) await mergeInto(tx, userId, keep.id, other.id);
  return true;
}

/**
 * One writer at a time for a person's entities (upgrade path). Every stored record updates the people it names
 * (yourself on nearly every one) inside its run's page or re-map batch transaction, so two sources writing at
 * once locked the same entity rows in different orders and deadlocked, one record a second; after an update
 * every source re-maps at once and almost nothing got through. Taken first in each such transaction; held
 * until it ends (a page or a batch of 100, so a second or two).
 */
export async function lockEntityWrites(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"writes:" + userId}))`);
}

/** A Postgres error another writer caused (deadlock, lock or serialization): the same write succeeds on a retry. */
export function isTransientDbError(e: unknown): boolean {
  for (let x = e as { code?: string; cause?: unknown } | undefined, n = 0; x && n < 5; x = x.cause as typeof x, n++) {
    if (x.code === "40P01" || x.code === "40001" || x.code === "55P03") return true;
  }
  return false;
}

/** Recounts item_count and last_seen_at for a user's entities (after a run, a merge, a removed source). */
export async function recountEntities(tx: Tx, userId: string): Promise<void> {
  // names, merges and counts change here: the next search reads the people again (D48)
  dropVocab(userId);
  // every entity row of the person: under the writers' lock, so a run's page never deadlocks with it
  await tx.transaction(async (t) => {
  await lockEntityWrites(t, userId);
  await t.execute(sql`
    update entities e set
      item_count = coalesce(c.n, 0),
      last_seen_at = coalesce(c.last, e.last_seen_at)
    from (
      select e2.id, count(distinct i.id)::int as n, max(i.occurred_at) as last
      from entities e2
      left join entity_links l on l.entity_id = e2.id
      left join items i on i.id = l.item_id and i.deleted_at is null and i.directory = false
      where e2.user_id = ${userId}
      group by e2.id
    ) c
    where e.id = c.id and e.user_id = ${userId}`);
  });
}

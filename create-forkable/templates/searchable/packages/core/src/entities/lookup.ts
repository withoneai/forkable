// A person or company from what someone typed (get_entity, timeline, changes): an id, "me", an email, a
// domain or a name. User text never reaches `like` unescaped (B15), the owner is found by "me" or their own
// name (B16), and a company typed the way people say it ("Globex Ventures", "Globex Inc.") finds the
// record the index has ("Globex") with a note saying so (improvement 5).

import { sql } from "drizzle-orm";
import type { EngineCtx } from "../ctx.js";
import { likeEscape } from "../like.js";
import { ownerIdentity } from "./owner.js";
import { unplus } from "./resolve.js";

export type EntityLookup =
  | { id: string; /** set when the match is not what was typed: "No \"Globex Ventures\"; showing Globex." */ note?: string }
  | { candidates: string[]; note?: string }
  | null;

const ME = new Set(["me", "myself", "i", "self", "my own", "the owner"]);
/** Words a company's legal name or a sub-brand adds that its record often lacks. */
const COMPANY_TAIL = new Set([
  "inc", "incorporated", "llc", "llp", "ltd", "limited", "corp", "corporation", "co", "company", "gmbh", "ag", "sa", "sas", "bv", "nv", "plc", "pty", "pte", "srl", "oy", "ab", "as",
  "ventures", "venture", "capital", "partners", "labs", "lab", "group", "holdings", "holding", "technologies", "technology", "tech", "software", "systems", "solutions",
  "global", "international", "hq", "studio", "studios", "digital", "consulting", "services", "the", "and", "&",
]);

/** The typed text, cleaned of the question around it ("who is Priya?" reads as "priya"). */
export function cleanEntityQuery(query: string): string {
  return query.trim().toLowerCase().replace(/^(who is|who's|what about|tell me about|who do i know at|people at)\s+/i, "").replace(/[?.!]+$/, "").replace(/\s+/g, " ").trim();
}

async function rows<T>(ctx: Pick<EngineCtx, "db">, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await ctx.db.execute(q)).rows as T[];
}

export async function findEntity(ctx: Pick<EngineCtx, "db">, userId: string, query: string): Promise<EntityLookup> {
  const raw = query.trim();
  const q = cleanEntityQuery(raw);
  if (!q) return null;
  if (/^ent_[a-z0-9]+$/i.test(raw)) {
    const r = await rows<{ id: string }>(ctx, sql`select id from entities where user_id = ${userId} and id = ${raw}`);
    return r.length ? { id: raw } : null;
  }
  const owner = await ownerIdentity(ctx, userId);
  if (ME.has(q) && owner.entityId) return { id: owner.entityId };
  if (owner.entityId && (owner.addresses.includes(q) || owner.addresses.includes(unplus(q)))) return { id: owner.entityId };
  const keys = [`email:${q}`, `domain:${q}`, ...(q.includes("+") ? [`email:${unplus(q)}`] : [])];
  const hit = await rows<{ id: string }>(ctx, sql`select id from entities where user_id = ${userId} and merged_into_id is null
    and (lower(coalesce(primary_email, '')) = ${q} or lower(coalesce(domain, '')) = ${q}
      or exists (select 1 from entity_keys k where k.entity_id = entities.id and k.user_id = ${userId} and k.key in (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})))
    order by item_count desc limit 1`);
  if (hit.length) return { id: hit[0]!.id };
  // the owner by their own name ("Dana Oyelaran", or just "Dana" when no one else has many items under it)
  const ownerName = owner.name?.toLowerCase().trim();
  if (owner.entityId && ownerName && ownerName === q) return { id: owner.entityId };
  const like = `%${likeEscape(q)}%`;
  const named = await rows<{ id: string; name: string; is_self: boolean }>(ctx, sql`select id, lower(name) as name, is_self from entities where user_id = ${userId} and merged_into_id is null
    and (item_count > 0 or is_self) and lower(name) like ${like} order by (lower(name) = ${q}) desc, is_self desc, item_count desc limit 6`);
  if (named.length) {
    // the owner's own first name ("Dana" for Dana Oyelaran): the owner, saying others also match
    const self = named.find((x) => x.is_self);
    const first = ownerName?.split(" ")[0];
    if (self && (first === q || self.name === q)) {
      const others = named.length - 1;
      return { id: self.id, note: others ? `Showing the owner. ${others} other ${others === 1 ? "record matches" : "records match"} "${raw}"; use an email or id for them.` : undefined };
    }
    const same = named.filter((x) => x.name === q);
    if (named.length === 1 || (same.length === 1 && named.filter((x) => x.name.startsWith(q)).length === 1)) return { id: (same[0] ?? named[0])!.id };
    return { candidates: named.map((x) => x.id) };
  }
  // a company typed the way people say it: drop legal and sub-brand words ("Globex Ventures LLC" -> "globex"),
  // then the last word, until a company's name or domain label is that text
  const words = q.replace(/[,.]/g, " ").split(/\s+/).filter(Boolean);
  const tries: string[] = [];
  let ws = [...words];
  while (ws.length > 1 && COMPANY_TAIL.has(ws[ws.length - 1]!)) { ws = ws.slice(0, -1); tries.push(ws.join(" ")); }
  for (let n = ws.length - 1; n >= 1; n--) tries.push(ws.slice(0, n).join(" "));
  for (const t of [...new Set(tries)]) {
    if (t.length < 3 || COMPANY_TAIL.has(t)) continue;
    const label = t.replace(/[^a-z0-9]/g, "");
    const found = await rows<{ id: string; name: string }>(ctx, sql`select id, name from entities where user_id = ${userId} and merged_into_id is null and type = 'company' and item_count > 0
      and (lower(name) = ${t} or lower(regexp_replace(name, '[^a-zA-Z0-9]', '', 'g')) = ${label} or split_part(lower(coalesce(domain, '')), '.', 1) = ${label}
        or lower(name) like ${`${likeEscape(t)} %`})
      order by (lower(name) = ${t}) desc, item_count desc limit 4`);
    if (!found.length) continue;
    const names = [...new Set(found.map((f) => f.name))];
    const note = `Nothing is named "${raw}". The closest ${found.length === 1 ? `company is ${names[0]}` : names.length === 1 ? `companies are ${found.length} records named ${names[0]}` : `companies are ${names.join(" or ")}`}.`;
    return found.length === 1 ? { id: found[0]!.id, note } : { candidates: found.map((f) => f.id), note };
  }
  return null;
}

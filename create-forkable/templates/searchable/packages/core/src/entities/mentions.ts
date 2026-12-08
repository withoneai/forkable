// Slack mentions by name (round 3, A7 / N10). Slack writes a mention as a user id ("<@U01ABCDEF>", stored as
// "@U01ABCDEF"); an agent reading that cannot tell who was asked. The people the Slack source already indexed
// carry their id as a key (ext:slack:u01abcdef), so a mention is written with the person's name instead, when a
// message is stored, and once at start for messages stored before (`repairSlackMentions`). An id nobody indexed
// stays as it is.

import { sql } from "drizzle-orm";
import type { Db, Tx } from "../db/client.js";

/** A Slack user or bot mention as stored ("@U01ABCDEF", "@W0123ABCD"). */
export const SLACK_MENTION = /(?<![\w.])@([UW][A-Z0-9]{6,})\b/g;
const SLACK_MENTION_SQL = "@[UW][A-Z0-9]{6,}";

/** Slack user id (upper case) to the person's name, from the people the index holds; the owner by their one name. */
export async function slackNames(db: Db | Tx, userId: string): Promise<Map<string, string>> {
  const r = (await db.execute(sql`select upper(substr(k.key, 11)) as id, e.name, e.is_self from entity_keys k join entities e on e.id = k.entity_id
    where k.user_id = ${userId} and k.key like 'ext:slack:%' and e.type = 'person' and e.merged_into_id is null`)).rows as { id: string; name: string; is_self: boolean }[];
  const owner = r.some((x) => x.is_self) ? ((await db.execute(sql`select name from users where id = ${userId}`)).rows[0] as { name: string | null } | undefined)?.name ?? null : null;
  const out = new Map<string, string>();
  for (const x of r) {
    const name = (x.is_self && owner ? owner : x.name)?.trim();
    // a record named after its own id or an address says nothing more than the id
    if (name && !name.includes("@") && name.toUpperCase() !== x.id) out.set(x.id, name);
  }
  return out;
}

/** The text with every known mention written as "@<name>"; unknown ids stay. */
export function nameMentions(text: string, names: Map<string, string>): string;
export function nameMentions(text: string | null, names: Map<string, string>): string | null;
export function nameMentions(text: string | null, names: Map<string, string>): string | null {
  if (!text || !names.size || !text.includes("@")) return text;
  return text.replace(SLACK_MENTION, (m, id: string) => {
    const n = names.get(id);
    return n ? `@${n}` : m;
  });
}

/**
 * Slack messages stored with mention ids: the known ones written by name (title, text and preview). Only
 * messages that still hold an id are read, 200 at a time in id order, so a stop half way resumes on the next
 * start and a second pass changes nothing. Returns the messages changed.
 */
export async function repairSlackMentions(db: Db, userId: string): Promise<number> {
  const names = await slackNames(db, userId);
  if (!names.size) return 0;
  let changed = 0;
  let after = "";
  for (;;) {
    const page = (await db.execute(sql`select id, title, body, snippet from items where user_id = ${userId} and platform = 'slack' and id > ${after}
      and (body ~ ${SLACK_MENTION_SQL} or snippet ~ ${SLACK_MENTION_SQL} or title ~ ${SLACK_MENTION_SQL}) order by id limit 200`)).rows as { id: string; title: string; body: string | null; snippet: string | null }[];
    if (!page.length) break;
    for (const it of page) {
      const title = nameMentions(it.title, names), body = nameMentions(it.body, names), snippet = nameMentions(it.snippet, names);
      if (title === it.title && body === it.body && snippet === it.snippet) continue;
      await db.execute(sql`update items set title = ${title}, body = ${body}, snippet = ${snippet} where id = ${it.id}`);
      changed++;
    }
    after = page[page.length - 1]!.id;
  }
  return changed;
}

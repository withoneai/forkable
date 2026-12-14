// Who owns what. Hunts belong to the One account that signed in, never to one browser's cookie:
// a new browser, a cleared cookie or signing out and back in finds the same hunts again.

import { HOME } from "./config.js";
import { movePair } from "./default-connect.js";
import { one, pool, q } from "./db.js";

/** Every table whose rows belong to one person. */
const OWNED = ["hunts", "runs", "companies", "people", "chats", "cli_tokens", "cli_codes", "calls", "sessions", "pitches", "threads", "drafts", "trash", "crm_pushes", "playbook"] as const;

/**
 * Move everything `from` owns to `to`, then remove `from`. One transaction: a crash halfway
 * leaves both people as they were. The newer Connect sign-in of the two is kept.
 */
export async function moveUser(from: string, to: string): Promise<void> {
  if (from === to) return;
  const c = await pool.connect();
  try {
    await c.query("begin");
    // A competitor both sign-ins have would break the one-per-domain rule: keep one.
    await c.query("delete from playbook a using playbook b where a.user_id = $1 and b.user_id = $2 and a.kind = 'competitor' and b.kind = 'competitor' and a.domain = b.domain", [from, to]);
    for (const t of OWNED) await c.query(`update ${t} set user_id = $2 where user_id = $1`, [from, to]);
    const cu = (await c.query<{ user_id: string; updated_at: Date }>("select user_id, updated_at from connect_users where user_id = any($1)", [[from, to]])).rows;
    const mine = cu.find((r) => r.user_id === to), theirs = cu.find((r) => r.user_id === from);
    if (theirs && (!mine || theirs.updated_at > mine.updated_at)) {
      await c.query("delete from connect_users where user_id = $1", [to]);
      await c.query("update connect_users set user_id = $2 where user_id = $1", [from, to]);
      // Scout's own app: the sealed pair goes with the sign-in, sealed again under the new id
      await movePair(c, from, to, HOME);
    } else if (theirs) {
      await c.query("delete from connect_users where user_id = $1", [from]);
    }
    await c.query(`update users u set one_user_id = coalesce(u.one_user_id, f.one_user_id), name = coalesce(u.name, f.name),
                     email = coalesce(u.email, f.email), avatar_url = coalesce(u.avatar_url, f.avatar_url)
                   from users f where u.id = $2 and f.id = $1`, [from, to]);
    await c.query("delete from users where id = $1", [from]);
    await c.query("commit");
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/**
 * This browser just signed in as `oneUserId`. If this computer already has a Scout person for
 * that One account, the browser joins them and brings anything it made. Returns who it is now.
 */
export async function adopt(sessionUser: string, oneUserId: string | null | undefined): Promise<string> {
  if (!oneUserId) return sessionUser;
  const owner = await one<{ id: string }>(
    `select id from users where one_user_id = $1 and id <> $2
     order by (select count(*) from hunts h where h.user_id = users.id) desc, created_at limit 1`, [oneUserId, sessionUser]);
  if (!owner) {
    await q("update users set one_user_id = $2 where id = $1", [sessionUser, oneUserId]);
    return sessionUser;
  }
  await moveUser(sessionUser, owner.id);
  return owner.id;
}

/**
 * On every start: people who share a One account become one person (the one with the most hunts
 * keeps the rest), and the empty people every cookie-less page load used to make are removed.
 * Then the database promises it can never happen again.
 */
export async function tidyOwners(log: (l: string) => void): Promise<void> {
  const dupes = (await q<{ one_user_id: string; ids: string[] }>(
    `select one_user_id, array_agg(id order by (select count(*) from hunts h where h.user_id = users.id) desc, created_at) ids
     from users where one_user_id is not null and id <> 'usr_sample' group by one_user_id having count(*) > 1`)).rows;
  for (const d of dupes) {
    const [keep, ...rest] = d.ids;
    for (const r of rest) await moveUser(r, keep!);
    log(`[scout] joined ${rest.length + 1} sign-ins of the same One account into one`);
  }
  const gone = await q(
    `delete from users u where u.id not in ('usr_local', 'usr_sample') and u.one_user_id is null and u.created_at < now() - interval '1 hour'
       and not exists (select 1 from connect_users x where x.user_id = u.id)
       and not exists (select 1 from hunts x where x.user_id = u.id)
       and not exists (select 1 from cli_tokens x where x.user_id = u.id)`);
  if (gone.rowCount) log(`[scout] removed ${gone.rowCount} empty sign-ins`);
  await q("create unique index if not exists users_one_user on users(one_user_id) where one_user_id is not null");
}

/** Hunts on this computer that belong to someone else signed in here before (another One account). */
export async function othersHere(userId: string) {
  return (await q<{ id: string; name: string | null; email: string | null; hunts: string; companies: string; people: string; chats: string; names: string[] }>(
    `select u.id, u.name, u.email,
       (select count(*) from hunts h where h.user_id = u.id) hunts,
       (select count(*) from companies c where c.user_id = u.id) companies,
       (select count(*) from people p where p.user_id = u.id) people,
       (select count(*) from chats ch where ch.user_id = u.id) chats,
       (select coalesce(array_agg(name order by created_at), '{}') from hunts h where h.user_id = u.id) names
     from users u where u.id <> $1 and u.id <> 'usr_sample' and exists (select 1 from hunts h where h.user_id = u.id)
     order by u.created_at`, [userId])).rows.map((r) => ({
    id: r.id, name: r.name, email: r.email, hunts: Number(r.hunts), companies: Number(r.companies), people: Number(r.people), chats: Number(r.chats), names: r.names,
  }));
}

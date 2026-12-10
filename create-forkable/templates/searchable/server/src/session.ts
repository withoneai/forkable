// The browser's session: cookie search_sid (httpOnly, SameSite=Lax, Secure on
// https, 400 days). The user row is created lazily on the first write.

import type { Context, MiddlewareHandler } from "hono";
import { generateCookie, getCookie, setCookie } from "hono/cookie";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { dbSchema, newId, type Db } from "@searchable/core";
import type { AppEnv, UserRow } from "./deps.js";
import { notSignedIn } from "./errors.js";
import { gatePassed, POD_OWNER_ID } from "./pod.js";
import { connectModeOf } from "./config.js";
import { markerLive } from "./default-connect.js";

export const SID_COOKIE = "search_sid";
const MAX_AGE = 400 * 24 * 60 * 60;
const { sessions, users, connectUsers } = dbSchema;

const cookieOptions = (secure: boolean) => ({ httpOnly: true, sameSite: "Lax" as const, secure, path: "/", maxAge: MAX_AGE });

export function isSecure(c: Context): boolean {
  return new URL(c.req.url).protocol === "https:" || c.req.header("x-forwarded-proto") === "https";
}

/** Mints search_sid when missing. */
export const sessionMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set("user", null);
  c.set("scopes", null);
  c.set("clientId", null);
  // A bearer request (CLI, scripts) never gets a browser session; apiBearer resolves it.
  if (/^Bearer\s/i.test(c.req.header("authorization") ?? "")) {
    c.set("sid", "");
    c.set("sidCookie", null);
    return next();
  }
  let sid = getCookie(c, SID_COOKIE);
  let minted: string | null = null;
  if (!sid || !/^[A-Za-z0-9_-]{16,80}$/.test(sid)) {
    sid = randomSid();
    setCookie(c, SID_COOKIE, sid, cookieOptions(isSecure(c)));
    minted = generateCookie(SID_COOKIE, sid, cookieOptions(isSecure(c)));
  }
  c.set("sid", sid);
  c.set("sidCookie", minted);
  c.set("user", null);
  c.set("scopes", null);
  c.set("clientId", null);
  await next();
};

/**
 * E-55: the sessions table keeps a hash of the cookie, never the cookie, so a copy of
 * the database cannot ride a browser session. "h:" marks a hashed row.
 */
export const sidKey = (sid: string) => `h:${createHash("sha256").update(sid).digest("hex")}`;

/** Hashes rows an older Searchable stored in the clear (boot; a quick update on a small table, safe to run again). */
export async function hashStoredSessions(db: Db): Promise<number> {
  const r = await db.execute(sql`update sessions set sid = 'h:' || encode(sha256(convert_to(sid, 'UTF8')), 'hex') where sid not like 'h:%'`);
  return r.rowCount ?? 0;
}

/** A fresh session id minted by the server (sign-in never keeps an id the browser came with, audit 2 H5). */
export const mintSid = (): string => randomSid();

/** Sets the session cookie on a response. */
export function setSidCookie(c: Context, sid: string): void {
  setCookie(c, SID_COOKIE, sid, cookieOptions(isSecure(c)));
}

function randomSid(): string {
  return `sid_${newId("usr").slice(4)}${newId("usr").slice(4)}`;
}

export async function userForSid(db: Db, sid: string): Promise<UserRow | null> {
  const [row] = await db.select({ user: users }).from(sessions).innerJoin(users, eq(users.id, sessions.userId)).where(eq(sessions.sid, sidKey(sid))).limit(1);
  return row?.user ?? null;
}

/** The sid's user, created with its session row when missing. */
export async function ensureUserForSid(db: Db, sid: string): Promise<UserRow> {
  const existing = await userForSid(db, sid);
  if (existing) return existing;
  const id = newId("usr");
  const [user] = await db.insert(users).values({ id }).returning();
  await db.insert(sessions).values({ sid: sidKey(sid), userId: id, generation: generationOf(id) }).onConflictDoUpdate({ target: sessions.sid, set: { userId: id, generation: generationOf(id), lastSeenAt: new Date() } });
  return (await userForSid(db, sid)) ?? user!;
}

/**
 * Points the sid at a user (sample sign-in, merge). It never ends an agent's sign-in:
 * opening the Acme sample in a browser is looking at a demo, not another account
 * signing in. Agent sign-ins end only when their account signs out or disconnects
 * (routes/account.ts), or when a different real account finishes Sign in with One
 * (connect.ts), see agent-signins.ts.
 */
export async function bindSid(db: Db, sid: string, userId: string): Promise<void> {
  await db.insert(sessions).values({ sid: sidKey(sid), userId, generation: generationOf(userId) }).onConflictDoUpdate({ target: sessions.sid, set: { userId, generation: generationOf(userId), lastSeenAt: new Date() } });
}

/** The account's sign-in generation now, for a session row bound to it (audit 3 High 6). */
export const generationOf = (userId: string) => sql<number>`coalesce((select signin_generation from users where id = ${userId}), 0)`;

/** Whether this browser session still counts for its real account: bound in the account's current sign-in generation. */
export async function sessionCurrent(db: Db, sid: string, user: { id: string; signinGeneration: number }): Promise<boolean> {
  if (!sid) return false;
  const [s] = await db.select({ userId: sessions.userId, generation: sessions.generation }).from(sessions).where(eq(sessions.sid, sidKey(sid))).limit(1);
  return !!s && s.userId === user.id && s.generation === user.signinGeneration;
}

export async function currentUser(c: Context<AppEnv>): Promise<UserRow | null> {
  const cached = c.get("user");
  if (cached) return cached;
  const deps = c.get("deps");
  let user = await userForSid(deps.db, c.get("sid"));
  // A pod has one owner. A browser session becomes that owner only on a request the pod's gate vouches for
  // (it passed the password); paths the gate passes through without it never do.
  if (!user && deps.env.POD && c.get("sid") && gatePassed(deps.env, c.req.header("x-one-gate"))) {
    await bindSid(deps.db, c.get("sid"), POD_OWNER_ID);
    user = await userForSid(deps.db, c.get("sid"));
  }
  if (user) c.set("user", user);
  return user;
}

/** A signed-in user: the sample user, or one whose sid finished Sign in with One. */
export async function signedInUser(c: Context<AppEnv>): Promise<UserRow | null> {
  const u = await currentUser(c);
  if (!u) return null;
  if (u.isSample) return u;
  const deps = c.get("deps");
  // audit 3 High 6: a session from before the account's sign-in was retired does not count, even after the
  // person signs in again somewhere else
  // (a bearer request has no browser session: resolveBearer checked its own generation and grant)
  if (!c.get("clientId") && !(await sessionCurrent(deps.db, c.get("sid"), u))) return null;
  const [cu] = await deps.db.select({ id: connectUsers.userId, reference: connectUsers.reference, clientId: connectUsers.clientId }).from(connectUsers).where(eq(connectUsers.userId, u.id)).limit(1);
  // a sign-in made on the other kind of Connect app (a fork that switched modes) does not count: sign in again
  // audit 3 High 5: and made by the app this server runs now (its client id), not only the right kind
  if (!markerLive(cu, deps.env)) return null;
  // audit 4 item 2: One said this grant is gone and its sign-out is still waiting: signed out meanwhile
  return (await retirementWaiting(deps.db, u.id)) ? null : u;
}

export async function requireUser(c: Context<AppEnv>): Promise<UserRow> {
  const u = await signedInUser(c);
  if (!u) throw notSignedIn();
  return u;
}

/** Audit 4 item 2: a sign-out after a lost grant that failed and waits for the scheduler's retry. */
export async function retirementWaiting(db: Db, userId: string): Promise<boolean> {
  const r = await db.execute(sql`select 1 from connect_retirements where user_id = ${userId} limit 1`);
  return r.rows.length > 0;
}

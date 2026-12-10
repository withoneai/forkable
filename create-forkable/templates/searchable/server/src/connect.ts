// Sign in with One. Connect is the only login: search_sid is the correlation id,
// and the callback is the one place Searchable learns who someone is (whoami on the
// grant). The code exchange stores its grant under a fresh staged id; whoami must
// name the One user, else the grant is dropped (fail closed). The account is then
// chosen by a stable id only (One user id, or cu_ when the account's One user id
// agrees; never email alone), only the initiating browser session is bound, and the
// first runs start off the request path (audit 6.2 #1 and #4).
//
// The authorize and callback legs call startAuthorization / completeAuthorization
// directly in Hono (the blocks MCP pattern), the same code the OAuth sign-in for
// the CLI and MCP reuses in Phase 3.

import { isLocalInstall, saveZoneIfUnset, zoneOr } from "@searchable/core";
import type { Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { and, eq, ne, sql } from "drizzle-orm";
import { createOneConnect, OneConnectError, parseUserReference, type OneConnectClient, type OneConnectKeyClient } from "@withone/connect/server";
import { markerVersion, retireForGrantLoss, type MarkerVersion } from "./account-retire.js";
import { dbSchema, ensureSources, forgetGrant, grantedConnections, withAccountsLock, type Db } from "@searchable/core";
import { connectConfigured, connectModeOf, type ServerEnv } from "./config.js";
import { createDefaultConnect, defaultOf, forgetDefaultPair, isStagedId, isStagedReference, markerLive, STAGED_REFERENCE, withUserLocks, type SealKeySource } from "./default-connect.js";
import type { AppEnv, Deps } from "./deps.js";
import { bindSid, currentUser, ensureUserForSid, generationOf, mintSid, setSidCookie, sidKey } from "./session.js";
import { endOtherAccountsAgentSignIns } from "./agent-signins.js";
import { endSignInGeneration, lockAccount } from "./signin-generation.js";
import { newId } from "@searchable/core";
import { messagePage } from "./oauth-pages.js";
import { approvedPending, bindOneState, claimApprovedPending, denyPending, finishPending, PENDING_COOKIE } from "./oauth.js";

const { users, sessions, connectUsers, connectTokens, settings, sources } = dbSchema;

export function createConnect(env: ServerEnv, db: Db, opts: { log?: (line: string) => void; keys?: SealKeySource } = {}): OneConnectClient | null {
  // A pod holds no client secret: it never exchanges a code, only calls with the key.
  const mode = connectModeOf(env);
  if (mode === "off") return null;
  // Searchable's own Connect app: token mode, the two token requests through the broker (default-connect.ts).
  if (mode === "default") return env.DEFAULT_APP ? createDefaultConnect(env, env.DEFAULT_APP, db, opts).client : null;
  if (mode === "pod" ? !(env.ONE_CLIENT_ID && env.ONE_CONNECT_KEY) : !connectConfigured(env)) return null;
  // 0.19's default scopes already include user:profile:read (whoami, /users/me).
  const client = createOneConnect({
    oneApiUrl: env.ONE_API_URL,
    clientId: env.ONE_CLIENT_ID!,
    clientSecret: env.ONE_CLIENT_SECRET ?? "",
    redirectUri: env.ONE_REDIRECT_URI!,
    permissionSet: env.ONE_PERMISSION_SET,
    connectKey: env.ONE_CONNECT_KEY!,
    returnTo: "/",
    userStore: {
      async saveUser(userId, plain) {
        const connectUserId = parseUserReference(plain)?.connectUserId ?? null;
        // a sign-in on the own app leaves no default-app pair behind to be refreshed later (audit 6.2 #6)
        await forgetDefaultPair(db, userId);
        // a staged sign-in is marked staged, so nothing treats it as signed in before promotion (audit 2 H2)
        const reference = isStagedId(userId) ? `${STAGED_REFERENCE}:${plain}` : plain;
        const clientId = env.ONE_CLIENT_ID ?? null;
        await db.insert(connectUsers).values({ userId, reference, connectUserId, clientId, updatedAt: new Date() })
          .onConflictDoUpdate({ target: connectUsers.userId, set: { reference, connectUserId, clientId, updatedAt: new Date() } });
      },
      async loadUser(userId) {
        const [row] = await db.select().from(connectUsers).where(eq(connectUsers.userId, userId)).limit(1);
        // audit 3 High 5: only a reference this own app made (another own app's, or a legacy one with no app, needs a fresh sign-in)
        if (!row || !env.ONE_CLIENT_ID || row.clientId !== env.ONE_CLIENT_ID) return null;
        // the staged marker answers only for its own stg_ id (whoami before promotion); never for an account
        if (isStagedId(userId)) return row.reference.startsWith(`${STAGED_REFERENCE}:`) ? row.reference.slice(STAGED_REFERENCE.length + 1) : null;
        return isStagedReference(row.reference) ? null : row.reference;
      },
      async clearUser(userId) {
        // an account's key-mode sign-in ending ends its bearers and codes in the same transaction (audit 2 H4)
        await db.transaction(async (tx) => {
          await tx.delete(connectUsers).where(eq(connectUsers.userId, userId));
          if (!isStagedId(userId)) await endSignInGeneration(db, userId, tx as unknown as Db);
        });
      },
    },
  }) as OneConnectKeyClient;
  return mode === "own" ? retireOnGrantLoss(client, db, opts.log) : client;
}

/**
 * The package's words when One says, for certain, that a user's grant is gone (key mode: revoked, or the person left
 * the space they granted from). Copied from @withone/connect's refusal.ts, which does not export it. The legacy bare
 * 403 says something less certain (it may be the app), so it does not retire anything.
 */
export const GRANT_GONE_MESSAGE = "This user's grant is gone: they revoked it, or left the space they granted from. Ask them to connect again.";
export const isGrantGone = (e: unknown): boolean => e instanceof OneConnectError && e.code === "reconnect_required" && e.message === GRANT_GONE_MESSAGE;

/**
 * One's own words on a raw 403 that says for certain the grant is gone (the key-mode refusal body the package reads:
 * type `secret_middleware_error` with one of these two messages). Copied from @withone/connect's refusal.ts
 * (KEY_REFUSAL_TYPE, ONE_SAYS.grantNotFound and tenantLeft), which does not export them. App paused and an invalid
 * key are about the app, not the grant, and retire nothing.
 */
export const KEY_REFUSAL_TYPE = "secret_middleware_error";
export const GRANT_GONE_WORDS = [
  "No live grant connects this application to that user. Ask the user to connect again.",
  "That user no longer belongs to an organization or project their grant names.",
];
/** Audit 4 item 2: a raw response (the package's public `fetch` returns it, never throws) that says the grant is gone. */
export async function isGrantGoneResponse(res: Response): Promise<boolean> {
  if (res.status !== 403) return false;
  try {
    const j = JSON.parse(await res.clone().text()) as { type?: unknown; message?: unknown; correlationId?: unknown };
    return j.type === KEY_REFUSAL_TYPE && typeof j.correlationId === "string" && typeof j.message === "string" && GRANT_GONE_WORDS.includes(j.message);
  } catch { return false; }
}

/**
 * Audit 3 High 5 and audit 4 item 2: in key mode the package reports a lost grant but keeps the reference, so a local
 * bearer could keep reading the cached index. When One says for certain the grant is gone, on a thrown error or on a
 * raw response, the account is retired (marker, generation, every bearer, code and browser session) before the answer
 * goes on. Only the grant version the call was made on is retired (the marker as it was before the call), so a late
 * refusal never signs out a newer sign-in. A retirement that fails is kept and retried (retireForGrantLoss).
 */
export function retireOnGrantLoss(client: OneConnectKeyClient, db: Db, log?: (line: string) => void): OneConnectKeyClient {
  const lost = async (userId: string, marker: MarkerVersion | null) => {
    if (marker && !isStagedId(userId)) await retireForGrantLoss(db, userId, marker, log);
  };
  const wrap = <F extends (userId: string, ...rest: never[]) => Promise<unknown>>(fn: F): F =>
    (async (userId: string, ...rest: never[]) => {
      const marker = await markerVersion(db, userId).catch(() => null);
      let out: unknown;
      try { out = await fn(userId, ...rest); } catch (e) {
        if (isGrantGone(e)) await lost(userId, marker);
        throw e;
      }
      if (out instanceof Response && (await isGrantGoneResponse(out))) await lost(userId, marker);
      return out;
    }) as F;
  return {
    ...client,
    listConnections: wrap(client.listConnections),
    listActions: wrap(client.listActions),
    searchActions: wrap(client.searchActions),
    getActionKnowledge: wrap(client.getActionKnowledge),
    runAction: wrap(client.runAction),
    fetch: wrap(client.fetch),
    getMcpToken: wrap(client.getMcpToken),
  } as OneConnectKeyClient;
}

interface Whoami { user?: { id?: string; name?: string | null; email?: string | null } }
interface OneMe { id?: string; avatar?: string | null; email?: string | null; firstName?: string | null; lastName?: string | null }
export interface OneProfile { id: string | null; name: string | null; email: string | null; avatarUrl: string | null }

const isPlaceholderAvatar = (url: string) => /picsum\.photos/.test(url);

/** The One account behind the grant: /users/whoami for who, /users/me for the picture. Paths have no /v1. */
export async function whoami(oneConnect: OneConnectClient, userId: string): Promise<OneProfile | null> {
  const read = async <T>(path: string): Promise<T> => {
    const res = await oneConnect.fetch(userId, path);
    if (!res.ok) throw new Error(`${path} answered ${res.status}`);
    return (await res.json()) as T;
  };
  const [who, me] = await Promise.allSettled([read<Whoami>("/users/whoami"), read<OneMe>("/users/me")]);
  if (who.status === "rejected" && me.status === "rejected") throw who.reason;
  const u = who.status === "fulfilled" ? who.value.user : undefined;
  const m = me.status === "fulfilled" ? me.value : undefined;
  if (!u && !m) return null;
  const meName = [m?.firstName, m?.lastName].filter(Boolean).join(" ").trim();
  const avatar = m?.avatar?.trim();
  return {
    id: u?.id ?? m?.id ?? null,
    name: u?.name?.trim() || meName || null,
    email: (u?.email ?? m?.email)?.trim().toLowerCase() || null,
    avatarUrl: avatar && /^https:\/\//.test(avatar) && !isPlaceholderAvatar(avatar) ? avatar : null,
  };
}

export interface ConnectedResult {
  userId: string;
  /** The fresh session id the initiating browser now holds (audit 2 H5); the one it came with is gone. */
  sid?: string;
  merged: boolean;
  sourceIds: string[];
  /** The account's sign-in generation at promotion: the generation a code for an OAuth client is bound to (audit 3 High 2). */
  generation?: number;
  /** Set when the sign-in was refused (fail closed): the staged grant was dropped and nothing was bound. */
  refused?: "identity_unknown" | "stage_unusable";
}

/** People whose sources are being set up after a sign-in (B-16): the home shows "Getting your tools ready" instead of "nothing shared". */
export const settingUpSources = new Set<string>();

/** The stage cannot be promoted (gone, unusable, or a refresh of unknown outcome): nothing is bound. */
class PromotionRefused extends Error {}

/** Postgres unique_violation, from pg or wrapped by drizzle. */
const isUniqueViolation = (e: unknown): boolean => {
  const x = e as { code?: string; cause?: { code?: string } };
  return x?.code === "23505" || x?.cause?.code === "23505";
};

/** A user row that holds nothing: made for a browser session before sign-in, no One identity, no grant, no sources. */
async function isBlankUser(db: Db, userId: string): Promise<boolean> {
  const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!u || u.isSample || u.oneUserId || u.email) return false;
  const [g] = await db.select({ id: connectUsers.userId }).from(connectUsers).where(eq(connectUsers.userId, userId)).limit(1);
  if (g) return false;
  const [src] = await db.select({ id: sources.id }).from(sources).where(eq(sources.userId, userId)).limit(1);
  return !src;
}

/** Drops a staged grant that is not going to be used: the package's own copy and any default-app pair. */
async function dropStaged(deps: Deps, stagedId: string): Promise<void> {
  await deps.oneConnect?.disconnect(stagedId).catch(() => {});
  await forgetDefaultPair(deps.db, stagedId);
  await deps.db.delete(connectUsers).where(eq(connectUsers.userId, stagedId));
  forgetGrant(stagedId);
}

/**
 * After a connected callback (audit 6.2 #1 and #4). `stagedId` is a fresh id the code exchange
 * stored its grant under; nothing else points at it yet.
 *
 * 1. whoami on the staged grant says who signed in. No One user id: refused, the staged grant is
 *    dropped, nothing is bound (fail closed).
 * 2. The account is chosen by a stable id only: the account whose One user id matches, else the one
 *    whose cu_ matches unless its One user id disagrees. A matching email alone never merges; an old
 *    account that has only the email is named in the log and left alone.
 * 3. No match: the staged id becomes a new account.
 * 4. Promotion under both people's token locks, in one transaction: the grant moves to the account
 *    (a CLI or MCP sign-in keeps the grant the account already holds, D41), and only the initiating
 *    browser session (`sid`) is bound to it. Another person's account and sessions are never touched.
 *
 * Pod mode passes the owner's id: the owner is decided already, so step 2 and 3 are skipped.
 *
 * `background`: the sign-in callback redirects at once and the sources are made after it
 * (audit B-16), so the person lands in the app and watches the first index come in.
 */
export async function onConnected(deps: Deps, stagedId: string, opts: { oauth?: boolean; background?: boolean; sid?: string; previousUserId?: string | null } = {}): Promise<ConnectedResult> {
  const { db } = deps;
  const oneConnect = deps.oneConnect;
  if (!oneConnect) return { userId: stagedId, merged: false, sourceIds: [] };
  const log = (line: string) => deps.log(`[search] connect: ${line}`);
  forgetGrant(stagedId);
  const pod = !!deps.env.POD;

  const who = await whoami(oneConnect, stagedId).catch((err: unknown) => {
    log(`whoami failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  });
  const email = who?.email ?? null;
  const oneUserId = who?.id ?? null;
  if (!oneUserId && !pod) {
    log("sign-in refused: One did not say who signed in, so the grant was not kept (sign in again)");
    await dropStaged(deps, stagedId);
    return { userId: stagedId, merged: false, sourceIds: [], refused: "identity_unknown" };
  }

  // The account to promote into (audit 2, stable identity). A cu_ id is per Connect app, so a cu_ match
  // counts only on the app this server runs now (rows from before 0020 carry no app: own mode only).
  const mode = connectModeOf(deps.env);
  const currentClient = mode === "default" ? deps.env.DEFAULT_APP?.clientId ?? null : deps.env.ONE_CLIENT_ID ?? null;
  const pickTarget = async (): Promise<string> => {
    const [mine] = await db.select().from(connectUsers).where(eq(connectUsers.userId, stagedId)).limit(1);
    const cu = mine?.connectUserId ?? null;
    const real = and(ne(users.id, stagedId), eq(users.isSample, false));
    // 1. the same One user
    let [match] = await db.select({ id: users.id }).from(users).where(and(eq(users.oneUserId, oneUserId!), real)).limit(1);
    // 2. the same cu_ on the same app, unless that account names another One user
    if (!match && cu && currentClient) {
      // audit 3 High 5: the same app only; a legacy row that names no app never matches
      const sameApp = sql`${connectUsers.clientId} = ${currentClient}`;
      const [byCu] = await db.select({ id: users.id, one: users.oneUserId }).from(connectUsers).innerJoin(users, eq(users.id, connectUsers.userId))
        .where(and(eq(connectUsers.connectUserId, cu), sameApp, ne(connectUsers.userId, stagedId), eq(users.isSample, false))).limit(1);
      if (byCu && (!byCu.one || byCu.one === oneUserId)) match = { id: byCu.id };
      else if (byCu) log("an account holds this cu_ but names another One user; not merged");
    }
    // email alone never merges (#4)
    if (!match && email) {
      const [byEmail] = await db.select({ id: users.id, one: users.oneUserId }).from(users).where(and(eq(users.email, email), real)).limit(1);
      if (byEmail && !byEmail.one) log("an older account has this email but no One user id; it was not merged, and its index stays with it");
    }
    // no match: a new account. The staged id never becomes an account (audit 2 H2).
    return match ? match.id : newId("usr");
  };
  let targetId = pod ? stagedId : await pickTarget();

  // audit 2 H5: the browser gets a session id minted now; the id it came with (maybe known to someone else) ends
  const newSid = opts.sid ? mintSid() : undefined;
  let createdAccount = false;
  let keepHeld = false;
  /** The account's sign-in generation at promotion: what a code for an OAuth client is bound to (audit 3 High 2). */
  let promotedGeneration: number | null = null;
  const tokens = defaultOf(oneConnect);
  if (targetId === stagedId) {
    // pod mode: the owner is decided already, nothing is staged
    await db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as Db;
      await tx.insert(users).values({ id: stagedId }).onConflictDoNothing();
      promotedGeneration = await lockAccount(tx, stagedId);
      if (opts.sid && newSid) {
        await tx.delete(sessions).where(eq(sessions.sid, sidKey(opts.sid)));
        await tx.insert(sessions).values({ sid: sidKey(newSid), userId: stagedId, generation: generationOf(stagedId) });
      }
    });
  } else {
    // audit 2 H3: making or claiming an account holds the lock "delete everything" takes, so a wipe never
    // runs between its check and a new person's first rows (taken before the per-person locks, never after)
    const refusedResult = await withAccountsLock(db, async () => {
      for (let attempt = 0; ; attempt++) {
      const isNew = !(await db.select({ id: users.id }).from(users).where(eq(users.id, targetId)).limit(1))[0];
      createdAccount = isNew;
      try {
        // Everything below is decided under both people's token locks and in one transaction (audit 2,
        // promotion): a refresh in flight cannot land between reading and writing either grant.
        keepHeld = await withUserLocks(db, [stagedId, targetId], () => db.transaction(async (txRaw) => {
          const tx = txRaw as unknown as Db;
          // the stage, reread: it must still be staged and usable (a sealed pair that opens and has no
          // refresh of unknown outcome, or a key-mode reference)
          const [stage] = await tx.select().from(connectUsers).where(eq(connectUsers.userId, stagedId)).limit(1);
          if (!stage || !isStagedReference(stage.reference)) throw new PromotionRefused("the sign-in is no longer staged");
          if (tokens ? !(await tokens.store.usable(stagedId, tx)) : !stage.reference.startsWith(`${STAGED_REFERENCE}:`)) throw new PromotionRefused("the staged sign-in cannot be used");
          // the account's own grant, reread: kept for a CLI or MCP sign-in (D41) only when it is live on
          // the app this server runs now, and (token mode) its pair opens with nothing pending
          const [held] = await tx.select({ reference: connectUsers.reference, clientId: connectUsers.clientId }).from(connectUsers).where(eq(connectUsers.userId, targetId)).limit(1);
          // audit 3 High 5: kept only when the app this server runs now made it (its client id)
          const heldLive = markerLive(held, deps.env) && (!tokens || (await tokens.store.usable(targetId, tx)));
          const keep = !!opts.oauth && heldLive;
          // the identity is claimed here, in the same transaction as the grant and the session: a second
          // first sign-in of the same One user meets the unique index and joins this account instead
          if (isNew) await tx.insert(users).values({ id: targetId, oneUserId });
          else await tx.update(users).set({ oneUserId }).where(eq(users.id, targetId));
          // audit 4 item 1: an existing account whose sign-in marker is not live on the app and mode this server runs
          // now (another Connect app, default to own, a legacy marker, or none at all) starts a new generation here,
          // inside the promotion: its old browser sessions, codes and bearer families stop counting, and only the
          // browser that just signed in is bound to the new generation below
          const switched = !isNew && !markerLive(held, deps.env);
          if (switched) await endSignInGeneration(tx, targetId, tx);
          // the account row locked, and its generation is the one this browser session is bound at (audit 3 High 6)
          const generation = (await lockAccount(tx, targetId)) ?? 0;
          promotedGeneration = generation;
          // only the initiating session: the staged id's own sessions (none but this one) and this sid
          await tx.update(sessions).set({ userId: targetId, generation }).where(eq(sessions.userId, stagedId));
          if (opts.sid && newSid) {
            await tx.delete(sessions).where(eq(sessions.sid, sidKey(opts.sid)));
            await tx.insert(sessions).values({ sid: sidKey(newSid), userId: targetId, generation });
          }
          if (keep) {
            await tx.delete(connectTokens).where(eq(connectTokens.userId, stagedId));
            await tx.delete(connectUsers).where(eq(connectUsers.userId, stagedId));
          } else {
            // both of the account's records go, whatever mode made them, then the stage takes their place
            await tx.delete(connectUsers).where(eq(connectUsers.userId, targetId));
            await tx.delete(connectTokens).where(eq(connectTokens.userId, targetId));
            if (tokens) await tokens.store.move(stagedId, targetId, tx);
            else await tx.update(connectUsers).set({ userId: targetId, reference: sql`regexp_replace(${connectUsers.reference}, '^staged:', '')`, updatedAt: new Date() }).where(eq(connectUsers.userId, stagedId));
          }
          // The staged id was minted for this sign-in: nothing of its own to keep.
          await tx.delete(settings).where(eq(settings.userId, stagedId));
          await tx.delete(users).where(eq(users.id, stagedId));
          return keep;
        }));
        break;
      } catch (err) {
        // another first sign-in of this One user won the race: promote into its account instead (once)
        if (attempt === 0 && isUniqueViolation(err)) { targetId = await pickTarget(); continue; }
        if (!(err instanceof PromotionRefused)) throw err;
        log(`sign-in refused: ${err.message}; nothing was bound (sign in again)`);
        await dropStaged(deps, stagedId);
        return { userId: stagedId, merged: false, sourceIds: [] as string[], refused: "stage_unusable" as const };
      }
      }
      return null;
    });
    if (refusedResult) return refusedResult;
    forgetGrant(targetId);
    if (!createdAccount) log(`merged a fresh sign-in into an existing account${keepHeld ? " (kept its grant reference)" : ""}`);
  }
  // the user this browser pointed at before, when it held nothing, is not kept
  if (opts.previousUserId && opts.previousUserId !== targetId && (await isBlankUser(db, opts.previousUserId))) {
    await db.delete(sessions).where(eq(sessions.userId, opts.previousUserId));
    await db.delete(settings).where(eq(settings.userId, opts.previousUserId));
    await db.delete(users).where(eq(users.id, opts.previousUserId));
  }
  const patch = { ...(who?.name ? { name: who.name } : {}), ...(email ? { email } : {}), ...(oneUserId ? { oneUserId } : {}), ...(who?.avatarUrl ? { avatarUrl: who.avatarUrl } : {}) };
  if (Object.keys(patch).length) await db.update(users).set(patch).where(eq(users.id, targetId));

  // One reads consent live, so a consent screen that ran again can still have changed the grant itself.
  // Say so when platforms Searchable indexes are gone; the sources and the semantic banner show it in the app.
  // A log line only, so it never holds the redirect back: the person waits on a blank tab
  // while the callback runs (audit B-16).
  void (async () => {
    try {
      const now = new Set((await grantedConnections(oneConnect, targetId)).map((c) => c.platform));
      const had = await db.selectDistinct({ platform: sources.platform }).from(sources).where(and(eq(sources.userId, targetId), ne(sources.status, "awaiting_grant")));
      const gone = had.map((h) => h.platform).filter((p) => !now.has(p));
      if (gone.length) log(`this sign-in's grant no longer has ${gone.join(", ")}${opts.oauth ? " (signed in from a CLI or MCP client)" : ""}`);
    } catch { /* a check only */ }
  })();

  // One source per indexable connection x enabled built-in profile, then the first runs.
  const setUp = async (): Promise<string[]> => {
    let ids: string[] = [];
    try {
      ids = await ensureSources(deps.ctx, targetId);
    } catch (err) {
      log(`could not list the grant's connections: ${err instanceof Error ? err.message : String(err)}`);
    }
    for (const id of ids) deps.scheduler.kick(id, { trigger: "first" });
    return ids;
  };
  let sourceIds: string[] = [];
  if (opts.background) {
    settingUpSources.add(targetId);
    void setUp().finally(() => settingUpSources.delete(targetId));
  } else {
    sourceIds = await setUp();
  }
  // the person's zone at first sign-in: on their own computer it is this computer's (audit D round 3); the browser updates it later
  if (isLocalInstall()) await saveZoneIfUnset(deps.ctx, targetId, zoneOr(null)).catch(() => {});
  await endOtherAccountsAgentSignIns(db, targetId);
  return { userId: targetId, merged: !createdAccount && targetId !== stagedId, sourceIds, ...(newSid ? { sid: newSid } : {}), ...(promotedGeneration !== null ? { generation: promotedGeneration } : {}) };
}

/** A sample session signing in with One gets its own fresh account, never the shared sample user. */
async function realUserForSid(deps: Deps, c: Context<AppEnv>): Promise<string> {
  const sid = c.get("sid");
  const u = await currentUser(c);
  if (u && !u.isSample) return u.id;
  if (u?.isSample) {
    const id = newId("usr");
    await deps.db.insert(users).values({ id });
    await bindSid(deps.db, sid, id);
    c.set("user", null);
    return id;
  }
  return (await ensureUserForSid(deps.db, sid)).id;
}

/** The path @withone/connect sets its flow cookie on: the callback URL's directory. */
export function txCookiePath(callbackUrl: string): string {
  return new URL(callbackUrl).pathname.replace(/\/[^/]*$/, "") || "/";
}

export function mountConnectRoutes(app: Hono<AppEnv>, deps: Deps): void {
  app.get("/api/one/authorize", async (c) => {
    // A pod's owner connected on One's dashboard; there is no second sign-in here.
    if (deps.env.POD) return c.redirect("/", 302);
    const oneConnect = deps.oneConnect;
    if (!oneConnect) return c.json({ error: { code: "not_found", message: "Sign in with One is not set up on this server. Open /setup/connect." } }, 404);
    await realUserForSid(deps, c);
    // audit 2 H1: an OAuth client's sign-in starts only from the request this session approved on its consent page,
    // and is tied to One's state for this sign-in; a plain web sign-in carries no OAuth approval at all.
    const forOAuth = c.req.query("oauth") === "1";
    const approved = forOAuth ? await approvedPending(deps, c, c.req.query("p")) : null;
    if (forOAuth && !approved) return c.html(messagePage("This sign-in expired", "Start the sign-in again from your app."), 400);
    if (!forOAuth && getCookie(c, PENDING_COOKIE)) deleteCookie(c, PENDING_COOKIE, { path: "/" });
    const returnTo = c.req.query("returnTo");
    const r = await oneConnect.startAuthorization({ returnTo: returnTo && returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : undefined });
    if (approved) {
      const state = new URL(r.redirectUrl).searchParams.get("state");
      if (!state || !(await bindOneState(deps, approved.id, state))) return c.html(messagePage("This sign-in expired", "Start the sign-in again from your app."), 400);
    }
    setCookie(c, r.cookie.name, r.cookie.value, { httpOnly: true, secure: r.cookie.options.secure, sameSite: "Lax", maxAge: r.cookie.options.maxAge, path: r.cookie.options.path });
    return c.redirect(r.redirectUrl, 302);
  });

  app.get("/api/one/callback", async (c) => {
    const oneConnect = deps.oneConnect;
    if (!oneConnect) return c.redirect("/?one_connect=error&one_connect_error=failed", 302);
    // The browser's session and who it pointed at before; the grant itself is staged under a fresh id
    // that nothing else points at, and moves to an account only once One says who signed in (audit 6.2 #1).
    const before = await currentUser(c);
    const stagedId = newId("stg");
    const result = await oneConnect.completeAuthorization({ userId: stagedId, url: c.req.url, getCookie: (name) => getCookie(c, name) });
    // cleared at the path the package set it on (the callback's directory, as at authorize), else it would linger until expiry (audit 2 Low)
    if (result.clearCookieName) deleteCookie(c, result.clearCookieName, { path: txCookiePath(c.req.url) });
    // An OAuth sign-in (CLI, MCP client): the request this session approved for exactly this One sign-in,
    // taken once (audit 2 H1). The pending cookie decides nothing here; a later consent page can overwrite it.
    const pending = await claimApprovedPending(deps, c, new URL(c.req.url).searchParams.get("state"));
    if (result.outcome === "connected") {
      let accountId: string | null = null;
      let promoted: { generation: number; sid: string | null } | null = null;
      try {
        const r = await onConnected(deps, stagedId, { oauth: !!pending, background: true, sid: c.get("sid"), previousUserId: before && !before.isSample ? before.id : null });
        if (!r.refused) {
          accountId = r.userId;
          if (r.generation !== undefined) promoted = { generation: r.generation, sid: r.sid ?? null };
          if (r.sid) { setSidCookie(c, r.sid); c.set("sid", r.sid); }
        }
      } catch (err) {
        deps.log(`[search] connect: post-callback step failed: ${err instanceof Error ? err.message : String(err)}`);
        await dropStaged(deps, stagedId).catch(() => {});
      }
      c.set("user", null);
      // fail closed: nothing was bound, the person is told sign-in did not finish
      if (!accountId) {
        if (pending) return denyPending(deps, c, pending, "access_denied", "Sign in with One did not finish.");
        return c.redirect("/?one_connect=error&one_connect_error=failed", 302);
      }
      // audit 3 High 2: the code is bound to the generation and session the promotion made, and issued only if
      // they still hold when it is inserted (a disconnect in between gets the client access_denied)
      if (pending) {
        if (!promoted) return denyPending(deps, c, pending, "access_denied", "Sign in with One did not finish.");
        return finishPending(deps, c, pending, { userId: accountId, generation: promoted.generation, sid: promoted.sid, isSample: false }, { consume: false });
      }
    } else {
      deps.log(`[search] connect: flow ended ${result.outcome}${result.code ? ` (${result.code})` : ""}`);
      if (pending) return denyPending(deps, c, pending, "access_denied", "Sign in with One did not finish.");
    }
    return c.redirect(result.redirectUrl, 302);
  });
}

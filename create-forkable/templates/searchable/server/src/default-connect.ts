// Searchable's default Connect app (SEARCHABLE_CONNECT unset or "default").
//
// A fresh fork signs people in on Searchable's OWN Connect app, so nobody runs
// `pnpm connect` or pastes anything before the first sign-in. A fork cannot carry
// a client secret, so this runs in token mode:
//
// - Each person gets an access token (about an hour) and a rotating refresh token
//   (30 days), sealed with AES-256-GCM in the connect_tokens table. The sealing key
//   never lives in the database: the macOS Keychain (service `searchable.tokens`),
//   else <SEARCHABLE_HOME>/connect-seal.key (0600).
// - Every call on the grant goes from this computer straight to One on that access
//   token. Only the two token requests (the code exchange after sign-in, and each
//   refresh) need the client secret, and only those go to Searchable's broker
//   (connect-broker/, https://searchable.one.new), which adds it.
// - The scheduler refreshes 10 minutes ahead, and so does every call before it
//   starts; the package refreshes once more on a 401. When One says the grant is
//   dead (invalid_grant) the pair is cleared, the person reads as signed out with
//   one plain line, and nothing retries it.
//
// An own Connect app (`pnpm connect`, SEARCHABLE_CONNECT=own) never runs this.

import { inTxRetry, retireAccountTx } from "./signin-generation.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { createOneConnect, OneConnectError, type OneConnect, type OneConnectClient, type OneConnectTokenStore, type OneConnectTokens } from "@withone/connect/server";
import { dbSchema, forgetGrant, waitLease, type Db } from "@searchable/core";
import { brokerError, connectModeOf, oneApiError, PROD_ONE_API, type DefaultApp, type ServerEnv } from "./config.js";
import type { SecurityRunner } from "./connect-store.js";

const { connectTokens, connectUsers, oauthTokens } = dbSchema;

type FetchInput = Parameters<typeof fetch>[0];
type FetchBody = NonNullable<Parameters<typeof fetch>[1]>["body"];

/** Never sent anywhere that matters: the reroute drops the Authorization header and the broker adds the real secret. */
export const PLACEHOLDER_SECRET = "not-a-secret-searchables-connect-broker-adds-the-real-one";
/** Refresh this far ahead of the access token's expiry, before any work starts. */
export const REFRESH_AHEAD_MS = 10 * 60 * 1000;
/** What a token-mode row says in connect_users.reference (key mode keeps a cu_ reference there). */
export const TOKEN_REFERENCE = "token";

/**
 * Staged sign-ins (audit 2 H2). The code exchange stores its grant under a fresh `stg_` id before
 * Searchable knows who signed in. Its marker is `staged` (token mode) or `staged:<reference>` (key
 * mode), which no mode accepts as signed in, so the scheduler, source setup, the refresh pass and
 * every signed-in check leave it alone. Promotion moves it to an account; an abandoned one expires.
 */
export const STAGED_REFERENCE = "staged";
export const STAGED_PREFIX = "stg_";
export const isStagedId = (userId: string): boolean => userId.startsWith(STAGED_PREFIX);
export const isStagedReference = (reference: string): boolean => reference === STAGED_REFERENCE || reference.startsWith(`${STAGED_REFERENCE}:`);
/** A stage older than this was abandoned (a sign-in takes seconds; One's consent page minutes at most). */
export const STAGE_TTL_MS = 15 * 60_000;

/** Drops abandoned stages: the marker and any sealed pair of a `stg_` id older than STAGE_TTL_MS. */
export async function dropAbandonedStages(db: Db, now = Date.now()): Promise<number> {
  const before = new Date(now - STAGE_TTL_MS);
  const old = await db.select({ id: connectUsers.userId }).from(connectUsers)
    .where(and(sql`${connectUsers.userId} like 'stg\_%'`, sql`${connectUsers.updatedAt} < ${before}`));
  const orphanPairs = await db.select({ id: connectTokens.userId }).from(connectTokens)
    .where(and(sql`${connectTokens.userId} like 'stg\_%'`, sql`${connectTokens.updatedAt} < ${before}`));
  const ids = [...new Set([...old, ...orphanPairs].map((r) => r.id))];
  for (const id of ids) {
    await db.transaction(async (tx) => {
      await tx.delete(connectTokens).where(eq(connectTokens.userId, id));
      await tx.delete(connectUsers).where(eq(connectUsers.userId, id));
    });
    forgetGrant(id);
  }
  return ids.length;
}
/** Plain words for a sign-in One ended. Shown once, on the sign-in screen. */
export const ENDED_MESSAGE = "Your sign-in with One ended. It was revoked in One or not used for 30 days. Sign in again to keep your index up to date.";

/** Whether a connect_users row was made by the Connect app this server runs now. */
export function referenceFitsMode(reference: string, mode: "default" | "own" | "off" | "pod"): boolean {
  if (mode === "off" || isStagedReference(reference)) return false;
  return mode === "default" ? reference === TOKEN_REFERENCE : reference !== TOKEN_REFERENCE;
}

type ModeEnv = Parameters<typeof connectModeOf>[0] & Pick<ServerEnv, "DEFAULT_APP">;

/** The client id of the Connect app this server runs now; null in off mode or when none is set. */
export function activeClientId(env: ModeEnv): string | null {
  const mode = connectModeOf(env);
  if (mode === "off") return null;
  return (mode === "default" ? env.DEFAULT_APP?.clientId : env.ONE_CLIENT_ID) ?? null;
}

/**
 * Audit 3 High 5: a sign-in marker counts only when it is the right KIND for the mode AND was made by the
 * Connect app this server runs now (its client id). A marker from another own app, or a legacy marker that
 * names no app, needs a fresh sign-in. Every check uses this: loading, promotion, the scheduler, browser
 * sessions and bearer tokens.
 */
export function markerLive(row: { reference: string; clientId: string | null } | null | undefined, env: ModeEnv): boolean {
  if (!row) return false;
  const client = activeClientId(env);
  return referenceFitsMode(row.reference, connectModeOf(env)) && !!client && row.clientId === client;
}

// ---- sealing ---------------------------------------------------------------

interface SealedPayload { u: string; a: string; r: string; e: number }
const SEAL_PREFIX = "v1.";

/** AES-256-GCM. The user id is inside the payload and is also the additional data, so a row moved to another user does not open. */
export function seal(key: Buffer, userId: string, tokens: OneConnectTokens): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(userId, "utf8"));
  const body: SealedPayload = { u: userId, a: tokens.accessToken, r: tokens.refreshToken, e: tokens.expiresAt };
  const ct = Buffer.concat([cipher.update(JSON.stringify(body), "utf8"), cipher.final()]);
  return SEAL_PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64");
}

/** The pair, or null when the row does not open for this user (another user's row, another key, damaged). */
export function unseal(key: Buffer, userId: string, sealed: string): OneConnectTokens | null {
  if (!sealed.startsWith(SEAL_PREFIX)) return null;
  try {
    const raw = Buffer.from(sealed.slice(SEAL_PREFIX.length), "base64");
    if (raw.length < 29) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(userId, "utf8"));
    decipher.setAuthTag(raw.subarray(12, 28));
    const body = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8")) as SealedPayload;
    if (body.u !== userId || typeof body.a !== "string" || typeof body.r !== "string" || typeof body.e !== "number") return null;
    return { accessToken: body.a, refreshToken: body.r, expiresAt: body.e };
  } catch {
    return null;
  }
}

/** Where the sealing key lives. Never in the database. */
export interface SealKeySource {
  /** The key, or null when there is none yet. */
  get(): Promise<Buffer | null>;
  /** The key, made once when there is none. Null when nothing will hold it. */
  getOrCreate(): Promise<Buffer | null>;
  readonly where: "keychain" | "file" | "memory";
}

const runSecurity: SecurityRunner = (args, stdin) =>
  new Promise((resolve) => {
    const child = spawn("/usr/bin/security", args, { stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", () => resolve({ code: 127, stdout: "" }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout: out }));
    child.stdin.end(stdin ?? "");
  });

/** A key kept only in memory (tests). */
export function memoryKeys(key: Buffer = randomBytes(32)): SealKeySource {
  return { where: "memory", get: async () => key, getOrCreate: async () => key };
}

/** The key could not be read (the Keychain or the file answered with an error): never replaced by a new one. */
export class SealKeyUnreadable extends Error {}

/**
 * The sealing key for one SEARCHABLE_HOME: the macOS Keychain (service `searchable.tokens`,
 * one entry per home), else <home>/connect-seal.key (0600). SEARCHABLE_SECRETS=file picks the file.
 *
 * Audit 6.2 #8: the key is made once and only once. Creation is create-if-absent (a Keychain add
 * without -U, a hard link that fails when the file exists), and the key is read back afterwards,
 * so two first sign-ins at the same moment seal with the same key, whichever won. A key that is
 * there but cannot be read is "unreadable", never "missing": no second key is made in its place,
 * and sealing fails in plain words instead.
 */
export function sealKeysFor(home: string, forced?: "keychain" | "file", security: SecurityRunner = runSecurity): SealKeySource {
  const useKeychain = forced === "file" ? false : forced === "keychain" ? true : process.platform === "darwin" && existsSync("/usr/bin/security");
  const file = join(home, "connect-seal.key");
  const service = "searchable.tokens";
  const account = `${createHash("sha1").update(home).digest("hex").slice(0, 10)}/seal-key`;
  let cached: Buffer | null = null;
  let creating: Promise<Buffer | null> | null = null;
  type Read = { state: "found"; key: Buffer } | { state: "missing" } | { state: "unreadable" };
  const parse = (text: string): Buffer | null => {
    const b = Buffer.from(text.trim(), "base64");
    return b.length === 32 ? b : null;
  };
  const readFile = (): Read => {
    let text: string;
    try { text = readFileSync(file, "utf8"); } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? { state: "missing" } : { state: "unreadable" }; }
    const key = parse(text);
    return key ? { state: "found", key } : { state: "unreadable" };
  };
  /** Writes the key only if no file is there (link fails with EEXIST), then the caller reads back. */
  const createFile = (key: Buffer): void => {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      writeFileSync(tmp, `${key.toString("base64")}\n`, { mode: 0o600, flag: "wx" });
      chmodSync(tmp, 0o600);
      try { linkSync(tmp, file); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    } finally { rmSync(tmp, { force: true }); }
  };
  const keychainRead = async (): Promise<Read> => {
    try {
      const r = await security(["find-generic-password", "-s", service, "-a", account, "-w"]);
      // 44: errSecItemNotFound. Any other failure is an error, not an absence.
      if (r.code === 44) return { state: "missing" };
      if (r.code !== 0) return { state: "unreadable" };
      const key = parse(r.stdout);
      return key ? { state: "found", key } : { state: "unreadable" };
    } catch { return { state: "unreadable" }; }
  };
  /** Adds the key only if no item is there: no -U, so an existing key is never overwritten. */
  const keychainCreate = async (key: Buffer): Promise<void> => {
    try {
      // on stdin, never on a command line another process could read
      await security(["-i"], `add-generic-password -s "${service}" -a "${account}" -l "Searchable: sign-in seal key" -j "Seals the One sign-in tokens Searchable keeps on this computer." -w "${key.toString("base64")}"\n`);
    } catch { /* read back decides */ }
  };
  let where: SealKeySource["where"] = useKeychain ? "keychain" : "file";
  /** The key where it lives now. Keychain first; a key the Keychain refused to hold lives in the file. */
  const current = async (): Promise<Read> => {
    if (useKeychain) {
      const k = await keychainRead();
      if (k.state !== "missing") { if (k.state === "found") where = "keychain"; return k; }
    }
    const f = readFile();
    if (f.state === "found") where = "file";
    return f;
  };
  const unreadable = () => new SealKeyUnreadable("Searchable could not read the key that seals its sign-ins (macOS Keychain or connect-seal.key). Allow Searchable in the Keychain, or check the file, then sign in again.");
  return {
    get where() { return where; },
    async get() {
      if (cached) return cached;
      const r = await current();
      if (r.state === "unreadable") throw unreadable();
      if (r.state === "found") cached = r.key;
      return cached;
    },
    async getOrCreate() {
      if (cached) return cached;
      // one creation at a time in this process; create-if-absent settles a race with another process
      creating ??= (async () => {
        try {
          const before = await current();
          if (before.state === "found") return (cached = before.key);
          if (before.state === "unreadable") throw unreadable();
          const key = randomBytes(32);
          if (useKeychain) {
            await keychainCreate(key);
            const k = await keychainRead();
            if (k.state === "found") { where = "keychain"; return (cached = k.key); }
            if (k.state === "unreadable") throw unreadable();
            // the Keychain would not hold it: the file, created only if absent
          }
          try { createFile(key); } catch { return null; }
          const f = readFile();
          if (f.state === "found") { where = "file"; return (cached = f.key); }
          if (f.state === "unreadable") throw unreadable();
          return null;
        } finally { creating = null; }
      })();
      return creating;
    },
  };
}

// ---- token store -------------------------------------------------------------

/** The one lock every change to a person's pair takes: refresh, save, merge, disconnect (audit 6.2 #6). */
const lockKey = (userId: string) => `connect-tokens:${userId}`;

/**
 * Runs `run` holding the token lock of every user named, taken in one order so two callers
 * can never wait on each other. A lock of its own (not a pooled transaction), so `run` may use
 * the pool or open its own transaction, on PGlite too.
 */
export async function withUserLocks<T>(db: Db, userIds: string[], run: () => Promise<T>): Promise<T> {
  const ids = [...new Set(userIds)].sort();
  const held: { release(): Promise<void> }[] = [];
  try {
    for (const id of ids) {
      const lease = await waitLease(db, lockKey(id), 90_000);
      if (!lease) throw new OneConnectError("request_failed", "Another Searchable process held this sign-in for too long. Try again.");
      held.push(lease);
    }
    return await run();
  } finally {
    for (const l of held.reverse()) await l.release();
  }
}

/**
 * Drops a person's default-app pair and its sign-in marker under the lock, whatever mode runs now:
 * a disconnect in own mode, or a sign-in on an own app, must not leave a default pair behind (#6).
 */
export async function forgetDefaultPair(db: Db, userId: string): Promise<void> {
  await withUserLocks(db, [userId], () => db.transaction(async (tx) => {
    await tx.delete(connectTokens).where(eq(connectTokens.userId, userId));
    await tx.delete(connectUsers).where(and(eq(connectUsers.userId, userId), eq(connectUsers.reference, TOKEN_REFERENCE)));
  }));
}

export interface DefaultTokenStore extends OneConnectTokenStore {
  /** A merge moved a fresh sign-in onto an existing account: the pair is sealed again under that account. Caller holds both locks. */
  move(from: string, to: string, tx?: Db): Promise<void>;
  /** A pair that opens behind its active marker with no refresh of unknown outcome. */
  usable(userId: string, tx?: Db): Promise<boolean>;
  /** Drops a fresh sign-in's pair (a CLI or MCP sign-in that keeps the account's own). Caller holds the lock. */
  drop(userId: string, tx?: Db): Promise<void>;
  /** Users signed in on this app with a live pair, for the scheduler's refresh pass. */
  users(): Promise<string[]>;
  /** Why this user's sign-in ended, when One ended it and they have not signed in again. */
  ended(userId: string): Promise<string | null>;
  /** #9: a refresh token is about to be sent. False when an earlier refresh's outcome was lost (sign in again). */
  beginRefresh(userId: string): Promise<boolean>;
  /** #9: the refresh's answer came back and was not a new pair, so the token was not spent. */
  refreshAnswered(userId: string): Promise<void>;
}

/** What the reroute knows about the request it is in: whose it is and whether it is a sign-in's code exchange. */
interface CallScope { userId?: string; exchange?: boolean }

export function createTokenStore(db: Db, keys: SealKeySource, pending: Map<string, string> = new Map(), log: (line: string) => void = () => {}, clientId: string | null = null, callScope: () => CallScope | undefined = () => undefined): DefaultTokenStore {
  /** A pair made on another Connect app is not this client's (#6); a legacy pair that names no app is not either (audit 3 High 5). */
  const ours = (rowClient: string | null) => !!clientId && rowClient === clientId;
  const readKey = async (): Promise<Buffer | null> => {
    try { return await keys.get(); } catch (e) {
      // the key is there but cannot be read: keep the pair, ask the person to fix it, never make a new key
      throw new OneConnectError("request_failed", e instanceof Error ? e.message : "Searchable could not read its seal key.");
    }
  };
  const sealKey = async (): Promise<Buffer> => {
    let key: Buffer | null;
    try { key = await keys.getOrCreate(); } catch (e) { throw new OneConnectError("request_failed", e instanceof Error ? e.message : "Searchable could not read its seal key."); }
    if (!key) throw new OneConnectError("request_failed", "Searchable could not keep the sign-in: nothing would hold the key that seals it.");
    return key;
  };
  const load = async (userId: string, from: Db = db): Promise<{ tokens: OneConnectTokens; connectUserId: string | null; pending: boolean } | null> => {
    const [row] = await from.select().from(connectTokens).where(eq(connectTokens.userId, userId)).limit(1);
    if (!row?.sealed || !ours(row.clientId)) return null;
    // a pair loads only behind its active marker: "token" for an account, "staged" for a stg_ id (audit 2)
    const [marker] = await from.select({ reference: connectUsers.reference, clientId: connectUsers.clientId }).from(connectUsers).where(eq(connectUsers.userId, userId)).limit(1);
    if (marker?.reference !== (isStagedId(userId) ? STAGED_REFERENCE : TOKEN_REFERENCE) || !ours(marker.clientId)) return null;
    const key = await readKey();
    const tokens = key ? unseal(key, userId, row.sealed) : null;
    return tokens ? { tokens, connectUserId: row.connectUserId, pending: !!row.refreshPendingAt } : null;
  };
  /** A new sign-in: the pair and the sign-in marker together, in one transaction (#6). */
  const writeSignIn = async (userId: string, tokens: OneConnectTokens, connectUserId: string | null, to: Db = db): Promise<void> => {
    const sealed = seal(await sealKey(), userId, tokens);
    const now = new Date();
    const run = async (tx: Db) => {
      await tx.insert(connectTokens)
        .values({ userId, sealed, expiresAt: new Date(tokens.expiresAt), connectUserId, clientId, endedAt: null, endedReason: null, refreshPendingAt: null, updatedAt: now })
        .onConflictDoUpdate({ target: connectTokens.userId, set: { sealed, expiresAt: new Date(tokens.expiresAt), clientId, endedAt: null, endedReason: null, refreshPendingAt: null, updatedAt: now, connectUserId } });
      // the row every signed-in check and the account merge read (key mode keeps a cu_ reference there);
      // a staged id gets the staged marker, which nothing treats as signed in (audit 2 H2)
      const reference = isStagedId(userId) ? STAGED_REFERENCE : TOKEN_REFERENCE;
      await tx.insert(connectUsers).values({ userId, reference, connectUserId, clientId, updatedAt: now })
        .onConflictDoUpdate({ target: connectUsers.userId, set: { reference, connectUserId, clientId, updatedAt: now } });
    };
    if (to === db) await db.transaction((tx) => run(tx as unknown as Db)); else await run(to);
  };
  /**
   * A refresh's new pair replaces the pair it rotated, and nothing else: it never makes a
   * sign-in marker (a person signed out meanwhile stays signed out) and never lands on a pair
   * of another app or a pair a new sign-in already replaced (#6).
   */
  const writeRefresh = async (userId: string, tokens: OneConnectTokens): Promise<void> => {
    const sealed = seal(await sealKey(), userId, tokens);
    const now = new Date();
    const done = await db.update(connectTokens)
      .set({ sealed, expiresAt: new Date(tokens.expiresAt), refreshPendingAt: null, updatedAt: now, ...(clientId ? { clientId } : {}) })
      .where(and(eq(connectTokens.userId, userId), isNotNull(connectTokens.sealed), clientId ? eq(connectTokens.clientId, clientId) : sql`false`))
      .returning({ id: connectTokens.userId });
    if (!done.length) throw new OneConnectError("request_failed", "The sign-in changed while it was being refreshed. Nothing was kept from the refresh.");
  };
  const remove = async (userId: string, to: Db = db): Promise<void> => {
    const run = async (tx: Db) => {
      await tx.delete(connectTokens).where(eq(connectTokens.userId, userId));
      await tx.delete(connectUsers).where(and(eq(connectUsers.userId, userId), sql`${connectUsers.reference} in (${TOKEN_REFERENCE}, ${STAGED_REFERENCE})`));
    };
    if (to === db) await db.transaction((tx) => run(tx as unknown as Db)); else await run(to);
  };
  return {
    async saveTokens(userId, tokens) {
      const sc = callScope();
      if (sc?.exchange) {
        // One's cu_ id, when the code exchange answered with one (read in the reroute, never the tokens)
        const cu = pending.get(userId) ?? null;
        pending.delete(userId);
        await writeSignIn(userId, tokens, cu);
      } else {
        await writeRefresh(userId, tokens);
      }
    },
    async loadTokens(userId) {
      return (await load(userId))?.tokens ?? null;
    },
    async clearTokens(userId, failed) {
      forgetGrant(userId);
      // The package calls this under the person's lock. A staged id is only dropped; an account is retired
      // whole, in one transaction (audit 3 High 1).
      if (!failed) return isStagedId(userId) ? remove(userId) : inTxRetry(db, (tx) => retireAccountTx(tx, userId));
      let retired = false;
      await inTxRetry(db, async (tx) => {
        retired = false;
        // only the pair One declared dead; a newer pair saved meanwhile survives
        const current = await load(userId, tx);
        if (current && current.tokens.refreshToken !== failed.refreshToken) return;
        // marker, pair (kept as an ended record), generation, every CLI, MCP and agent sign-in: together
        await retireAccountTx(tx, userId, { ended: true });
        retired = true;
      });
      if (!retired) return;
      log(`[search] connect: One ended a sign-in (revoked, or not used for 30 days); that person is signed out until they sign in again, here and in their AI apps and CLI`);
    },
    async withLock(userId, run) {
      return withUserLocks(db, [userId], run);
    },
    async move(from, to, tx = db) {
      // never silently (audit 2): a stage that does not open, or whose refresh outcome is unknown, refuses the move
      const current = await load(from, tx);
      if (!current) throw new OneConnectError("not_connected", "The sign-in to move is gone or does not open.");
      if (current.pending) throw new OneConnectError("request_failed", "The sign-in to move has a refresh of unknown outcome.");
      await remove(from, tx);
      await tx.delete(connectTokens).where(eq(connectTokens.userId, to));
      await writeSignIn(to, current.tokens, current.connectUserId, tx);
    },
    async usable(userId, tx = db) {
      const current = await load(userId, tx);
      return !!current && !current.pending;
    },
    async drop(userId, tx = db) {
      await remove(userId, tx);
    },
    async users() {
      // signed in on this app now (a token marker), with a live pair of this app
      const rows = await db.select({ id: connectTokens.userId }).from(connectTokens)
        .innerJoin(connectUsers, and(eq(connectUsers.userId, connectTokens.userId), eq(connectUsers.reference, TOKEN_REFERENCE), clientId ? eq(connectUsers.clientId, clientId) : sql`false`))
        .where(and(isNotNull(connectTokens.sealed), clientId ? eq(connectTokens.clientId, clientId) : sql`false`));
      return rows.map((r) => r.id);
    },
    async ended(userId) {
      const [row] = await db.select({ sealed: connectTokens.sealed, reason: connectTokens.endedReason }).from(connectTokens).where(eq(connectTokens.userId, userId)).limit(1);
      return row && !row.sealed && row.reason ? ENDED_MESSAGE : null;
    },
    async beginRefresh(userId) {
      const [row] = await db.select({ pendingAt: connectTokens.refreshPendingAt }).from(connectTokens).where(eq(connectTokens.userId, userId)).limit(1);
      if (row?.pendingAt) return false;
      await db.update(connectTokens).set({ refreshPendingAt: new Date() }).where(eq(connectTokens.userId, userId));
      return true;
    },
    async refreshAnswered(userId) {
      await db.update(connectTokens).set({ refreshPendingAt: null }).where(eq(connectTokens.userId, userId));
    },
  };
}

// ---- the token reroute -------------------------------------------------------

interface Scope extends CallScope {
  tokenUrl: string;
  brokerTokenUrl: string;
  pending: Map<string, string>;
  store?: DefaultTokenStore;
  log?: (line: string) => void;
}

/**
 * A refresh answer that says the token was not spent: the broker turned it down before calling One
 * (`X-Searchable-Broker: refused`, audit 2), or One itself answered with a definitive OAuth error, which the
 * broker marks `X-Searchable-One-Answer: oauth-error` (status 400 or 401 and a readable OAuth error body,
 * audit 3 Medium 2). Everything else after dispatch leaves the outcome unknown and the mark set: a 5xx, a 408
 * or 429, a gateway's page, a redirect, a timeout, and any 4xx without the broker's label (an older broker).
 */
export const definitiveRefusal = async (answer: Response): Promise<boolean> => {
  const stage = answer.headers.get("X-Searchable-Broker");
  if (stage === "refused") return true;
  if (!(stage === "upstream" && answer.headers.get("X-Searchable-One-Answer") === "oauth-error" && (answer.status === 400 || answer.status === 401))) return false;
  // audit 4: and the error itself must be one that proves the refresh was refused before the token was spent;
  // server_error and temporarily_unavailable (and anything unknown) stay indeterminate at every status
  try {
    const j = (await answer.clone().json()) as { error?: unknown };
    return typeof j.error === "string" && REFUSED_BEFORE_SPENDING.has(j.error);
  } catch { return false; }
};
/** The same narrow list the broker uses (connect-broker/src/broker.ts). */
export const REFUSED_BEFORE_SPENDING = new Set(["invalid_grant", "invalid_request", "invalid_client", "unauthorized_client", "unsupported_grant_type", "invalid_scope"]);

const scope = new AsyncLocalStorage<Scope>();
let installed = false;
let original: typeof fetch | null = null;
/** For tests: how many token posts went to the broker. */
export const rerouteStats = { rerouted: 0 };

const urlOf = (input: FetchInput): string => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
const methodOf = (input: FetchInput, init?: RequestInit): string => (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();

/**
 * @withone/connect 1.1 posts its two token requests with the global `fetch` to
 * `${oneApiUrl}/oauth/token` and takes no fetch or token URL of its own. So one
 * wrapper goes around the global fetch, and it moves exactly one request: a POST
 * to that exact URL, made while the default client's method is running (an
 * AsyncLocalStorage scope). Any other URL or method, and anything outside that
 * scope (an own app in key mode, a provider call), goes on untouched.
 */
function installReroute(): void {
  if (installed) return;
  installed = true;
  original = globalThis.fetch;
  const passThrough = original;
  globalThis.fetch = async function searchableFetch(input: FetchInput, init?: RequestInit): Promise<Response> {
    const s = scope.getStore();
    if (!s || methodOf(input, init) !== "POST" || urlOf(input) !== s.tokenUrl) return passThrough(input, init);
    const body = init?.body ?? (typeof input === "object" && "body" in input && !(input instanceof URL) ? await (input as Request).text() : undefined);
    const isRefresh = new URLSearchParams(String(body ?? "")).get("grant_type") === "refresh_token";
    // #9: a refresh whose outcome was lost earlier is never sent again: One may have rotated it, and a
    // second use of a rotated token revokes the whole grant. The person signs in again instead.
    if (isRefresh && s.userId && s.store && !(await s.store.beginRefresh(s.userId))) {
      s.log?.(`[search] connect: an earlier refresh did not report back, so its token is not sent again; that person signs in again`);
      return new Response(JSON.stringify({ error: "invalid_grant", error_description: "An earlier refresh did not finish." }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    rerouteStats.rerouted++;
    // No Authorization: the broker holds the secret. The body is the grant's own form, as the package wrote it.
    const answer = await passThrough(s.brokerTokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body as FetchBody,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    // A refusal means nothing was spent; a new pair clears the mark when it is saved. A timeout, a
    // network error or a 5xx leaves the mark: the outcome is unknown.
    if (isRefresh && s.userId && s.store && (await definitiveRefusal(answer))) await s.store.refreshAnswered(s.userId);
    // The code exchange's answer may name One's cu_ id. Read that one field; the tokens stay with the package.
    if (answer.ok && s.userId && s.exchange) {
      try {
        const j = (await answer.clone().json()) as { connect_user_id?: unknown };
        if (typeof j.connect_user_id === "string" && /^cu_[A-Za-z0-9_-]{1,100}$/.test(j.connect_user_id)) s.pending.set(s.userId, j.connect_user_id);
      } catch { /* not JSON: the package reports it */ }
    }
    return answer;
  } as typeof fetch;
}

/** Tests only: the fetch the wrapper passes everything else to. */
export const originalFetch = (): typeof fetch => original ?? globalThis.fetch;

/** One refusing the access token itself (its bare "401 Unauthorized", or its JSON error with a correlation id), not a provider's 401. */
function isTokenRefusal(body: string): boolean {
  if (body.trim() === "401 Unauthorized") return true;
  try {
    const j = JSON.parse(body) as { type?: unknown; correlationId?: unknown };
    return typeof j.type === "string" && typeof j.correlationId === "string";
  } catch { return false; }
}

/** A dead grant reads the way key mode says it, so the scheduler and the routes treat both alike. */
const asReconnect = (err: unknown): unknown => {
  if (err instanceof OneConnectError && (err.code === "refresh_failed" || err.code === "not_connected")) {
    return new OneConnectError("reconnect_required", "Searchable lost its access in One. Sign in with One again.", err.status);
  }
  return err;
};

export interface DefaultConnect {
  client: OneConnect;
  app: DefaultApp;
  store: DefaultTokenStore;
  keys: SealKeySource;
  /** Refreshes ahead (10 minutes); never throws for a broker or network failure while the access token lives. */
  ensureFresh(userId: string): Promise<"fresh" | "refreshed" | "kept" | "signed_out" | "none">;
}

const defaultFor = new WeakMap<OneConnectClient, DefaultConnect>();
/** The default-app wrapper behind a client, when the client is the default (token mode) one. */
export const defaultOf = (c: OneConnectClient | null | undefined): DefaultConnect | null => (c ? defaultFor.get(c) ?? null : null);

const keysByHome = new Map<string, SealKeySource>();

/**
 * The token-mode client on Searchable's own Connect app. Every method runs inside
 * the reroute scope, and every call on the grant first refreshes a pair that ends
 * within 10 minutes: the one place requests and the scheduler both go through.
 */
export function createDefaultConnect(env: Pick<ServerEnv, "HOME" | "SECRETS" | "ONE_API_URL" | "ALLOW_LOCAL_ONE">, app: DefaultApp, db: Db, opts: { keys?: SealKeySource; log?: (line: string) => void } = {}): DefaultConnect {
  const log = opts.log ?? (() => {});
  const keys = opts.keys ?? keysByHome.get(env.HOME) ?? sealKeysFor(env.HOME, env.SECRETS);
  keysByHome.set(env.HOME, keys);
  const pending = new Map<string, string>();
  const store = createTokenStore(db, keys, pending, log, app.clientId, () => scope.getStore());
  // pinned: the person's access tokens and the broker's answers come from these two only (audit 6.2 #2)
  const apiBad = oneApiError(env.ONE_API_URL, !!env.ALLOW_LOCAL_ONE);
  if (apiBad) throw new Error(apiBad);
  const brokerBad = brokerError(app.brokerUrl, !!env.ALLOW_LOCAL_ONE);
  if (brokerBad) throw new Error(brokerBad);
  const oneApiUrl = (env.ONE_API_URL ?? PROD_ONE_API).replace(/\/+$/, "");
  const raw = createOneConnect({
    mode: "token",
    oneApiUrl,
    clientId: app.clientId,
    clientSecret: PLACEHOLDER_SECRET,
    redirectUri: app.redirectUri,
    returnTo: "/",
    tokenStore: store,
  });
  installReroute();
  const base: Scope = { tokenUrl: `${oneApiUrl}/oauth/token`, brokerTokenUrl: `${app.brokerUrl}/oauth/token`, pending, store, log };
  const inScope = <T>(run: () => Promise<T>, userId?: string, exchange = false): Promise<T> => scope.run({ ...base, userId, exchange }, run);

  const ensureFresh: DefaultConnect["ensureFresh"] = (userId) =>
    inScope(async () => {
      const before = await store.loadTokens(userId);
      if (!before) return "none";
      if (before.expiresAt > Date.now() + REFRESH_AHEAD_MS) return "fresh";
      try {
        const after = await raw.refreshIfExpiring(userId, { withinMs: REFRESH_AHEAD_MS });
        return after.refreshToken === before.refreshToken ? "fresh" : "refreshed";
      } catch (err) {
        if (err instanceof OneConnectError && err.code === "refresh_failed") return "signed_out";
        // the broker or the network failed (502, 503, 429, a timeout): the tokens are kept, try again later
        log(`[search] connect: refresh put off (${err instanceof OneConnectError ? err.code : "error"}${err instanceof OneConnectError && err.status ? ` ${err.status}` : ""}); the sign-in is kept`);
        return "kept";
      }
    }, userId);

  const guarded = <A extends unknown[], R>(fn: (userId: string, ...rest: A) => Promise<R>) =>
    (userId: string, ...rest: A): Promise<R> =>
      inScope(async () => {
        await ensureFresh(userId);
        try { return await fn(userId, ...rest); } catch (err) { throw asReconnect(err); }
      }, userId);

  const client: OneConnect = {
    ...raw,
    mode: "token",
    startAuthorization: raw.startAuthorization,
    completeAuthorization: (input) => inScope(() => raw.completeAuthorization(input), input.userId, true),
    isConnected: (userId) => inScope(() => raw.isConnected(userId), userId),
    disconnect: (userId) => inScope(() => raw.disconnect(userId), userId),
    listConnections: guarded(raw.listConnections),
    listActions: guarded(raw.listActions),
    searchActions: guarded(raw.searchActions),
    getActionKnowledge: guarded(raw.getActionKnowledge),
    runAction: guarded(raw.runAction),
    // the package's own calls refresh once on One's 401; its public fetch does not, so this one does
    fetch: guarded(async (userId: string, path: string, init?: RequestInit) => {
      const first = await raw.fetch(userId, path, init);
      if (first.status !== 401 || !isTokenRefusal(await first.clone().text())) return first;
      await raw.refreshTokens(userId);
      return raw.fetch(userId, path, init);
    }),
    getMcpToken: guarded(raw.getMcpToken),
    getAccessToken: guarded(raw.getAccessToken),
    getTokens: (userId) => inScope(() => raw.getTokens(userId), userId),
    refreshTokens: (userId) => inScope(() => raw.refreshTokens(userId), userId),
    refreshIfExpiring: (userId, options) => inScope(() => raw.refreshIfExpiring(userId, options), userId),
  };
  const wrapped: DefaultConnect = { client, app, store, keys, ensureFresh };
  defaultFor.set(client, wrapped);
  return wrapped;
}

/** Refreshes every live pair that ends within 10 minutes. The scheduler runs it each tick. */
export async function refreshAll(dc: DefaultConnect): Promise<{ refreshed: number; signedOut: number; kept: number }> {
  const out = { refreshed: 0, signedOut: 0, kept: 0 };
  const soon = await dc.store.users();
  for (const userId of soon) {
    const r = await dc.ensureFresh(userId);
    if (r === "refreshed") out.refreshed++;
    else if (r === "signed_out") out.signedOut++;
    else if (r === "kept") out.kept++;
  }
  return out;
}

/** Another account that already holds this cu_ id in token mode (the merge reads connect_users too; this is for tests). */
export async function tokenUserByConnectId(db: Db, connectUserId: string, notUserId: string): Promise<string | null> {
  const [row] = await db.select({ id: connectTokens.userId }).from(connectTokens)
    .where(and(eq(connectTokens.connectUserId, connectUserId), sql`${connectTokens.userId} <> ${notUserId}`)).limit(1);
  return row?.id ?? null;
}

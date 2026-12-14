// Scout's default Connect app (SCOUT_CONNECT unset or "default"). Ported from Searchable's
// server/src/default-connect.ts to Scout's plain pg.
//
// A fresh copy of Scout signs people in on Scout's OWN Connect app, so nobody runs
// `pnpm connect` or pastes anything before the first sign-in. A copy cannot carry a client
// secret, so this runs in token mode:
//
// - Each person gets an access token and a rotating refresh token (30 days), sealed with
//   AES-256-GCM in the connect_tokens table. The sealing key never lives in the database: the
//   macOS Keychain (service `scout.tokens`), else <SCOUT_HOME>/connect-seal.key (0600).
// - Every call on the grant goes from this computer straight to One (https://api.withone.ai) on
//   that access token. Only the two token requests (the code exchange after sign-in, and each
//   refresh) need the client secret, and only those go to Scout's broker (connect-broker/,
//   https://scout.one.new), which adds it. They carry no Authorization header from here.
// - A timer refreshes 10 minutes ahead, and so does every call before it starts; the package
//   refreshes once more on a 401. When One says the grant is dead (invalid_grant) the pair is
//   cleared, the person reads as signed out with one plain line, and nothing retries it.
//
// An own Connect app (`pnpm connect`, SCOUT_CONNECT=own) never runs this.

import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type pg from "pg";
import { createOneConnect, OneConnectError, type OneConnect, type OneConnectTokenStore, type OneConnectTokens } from "@withone/connect/server";
import { PROD_ONE_API, type DefaultApp } from "./config.js";
import type { SecurityRunner } from "./connect-store.js";
import { pool } from "./db.js";

type FetchInput = Parameters<typeof fetch>[0];
type FetchBody = NonNullable<Parameters<typeof fetch>[1]>["body"];
type Q = Pick<pg.Pool, "query">;

/** Never sent anywhere that matters: the reroute drops the Authorization header and the broker adds the real secret. */
export const PLACEHOLDER_SECRET = "not-a-secret-scouts-connect-broker-adds-the-real-one";
/** Refresh this far ahead of the access token's expiry, before any work starts. */
export const REFRESH_AHEAD_MS = 10 * 60 * 1000;
/** What a token-mode row says in connect_users.reference (key mode keeps a cu_ reference there). */
export const TOKEN_REFERENCE = "token";
/** Plain words for a sign-in One ended. Shown once, on the sign-in screen. */
export const ENDED_MESSAGE = "Your sign-in with One ended. It was revoked in One or not used for 30 days. Sign in with One again.";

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
  get(): Promise<Buffer | null>;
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
 * The sealing key for one SCOUT_HOME: the macOS Keychain (service `scout.tokens`, one entry per
 * home), else <home>/connect-seal.key (0600). SCOUT_SECRETS=file picks the file.
 * Made once and only once: creation is create-if-absent and read back afterwards. A key that is
 * there but cannot be read is "unreadable", never "missing": no second key is made in its place.
 */
export function sealKeysFor(home: string, forced?: "keychain" | "file", security: SecurityRunner = runSecurity): SealKeySource {
  const useKeychain = forced === "file" ? false : forced === "keychain" ? true : process.platform === "darwin" && existsSync("/usr/bin/security");
  const file = join(home, "connect-seal.key");
  const service = "scout.tokens";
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
      await security(["-i"], `add-generic-password -s "${service}" -a "${account}" -l "Scout: sign-in seal key" -j "Seals the One sign-in tokens Scout keeps on this computer." -w "${key.toString("base64")}"\n`);
    } catch { /* read back decides */ }
  };
  let where: SealKeySource["where"] = useKeychain ? "keychain" : "file";
  const current = async (): Promise<Read> => {
    if (useKeychain) {
      const k = await keychainRead();
      if (k.state !== "missing") { if (k.state === "found") where = "keychain"; return k; }
    }
    const f = readFile();
    if (f.state === "found") where = "file";
    return f;
  };
  const unreadable = () => new SealKeyUnreadable("Scout could not read the key that seals its sign-ins (macOS Keychain or connect-seal.key). Allow Scout in the Keychain, or check the file, then sign in again.");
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

const keysByHome = new Map<string, SealKeySource>();
/** One key source per home for the whole process. */
export function keysFor(home: string): SealKeySource {
  let k = keysByHome.get(home);
  if (!k) {
    const forced = process.env.SCOUT_SECRETS === "file" ? "file" : process.env.SCOUT_SECRETS === "keychain" ? "keychain" : undefined;
    k = sealKeysFor(home, forced);
    keysByHome.set(home, k);
  }
  return k;
}

// ---- token store -------------------------------------------------------------

/**
 * Runs `run` holding a Postgres advisory lock for this person's pair: refresh, save and sign-out
 * never interleave, even across two Scout processes on one database. The lock lives on a client of
 * its own, so `run` may use the pool.
 */
export async function withUserLock<T>(userId: string, run: () => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("select pg_advisory_lock(hashtextextended($1, 0))", [`connect-tokens:${userId}`]);
    try { return await run(); } finally { await c.query("select pg_advisory_unlock(hashtextextended($1, 0))", [`connect-tokens:${userId}`]).catch(() => {}); }
  } finally {
    c.release();
  }
}

export interface DefaultTokenStore extends OneConnectTokenStore {
  /** Users signed in on this app with a live pair, for the refresh timer. */
  users(): Promise<string[]>;
  /** Why this user's sign-in ended, when One ended it and they have not signed in again. */
  ended(userId: string): Promise<string | null>;
  /** A refresh token is about to be sent. False when an earlier refresh's outcome was lost (sign in again). */
  beginRefresh(userId: string): Promise<boolean>;
  /** The refresh's answer came back and was not a new pair, so the token was not spent. */
  refreshAnswered(userId: string): Promise<void>;
}

/** What the reroute knows about the request it is in: whose it is and whether it is a sign-in's code exchange. */
interface CallScope { userId?: string; exchange?: boolean }

export function createTokenStore(db: Q, keys: SealKeySource, clientId: string, pending: Map<string, string>, log: (line: string) => void, callScope: () => CallScope | undefined): DefaultTokenStore {
  const readKey = async (): Promise<Buffer | null> => {
    try { return await keys.get(); } catch (e) {
      throw new OneConnectError("request_failed", e instanceof Error ? e.message : "Scout could not read its seal key.");
    }
  };
  const sealKey = async (): Promise<Buffer> => {
    let key: Buffer | null;
    try { key = await keys.getOrCreate(); } catch (e) { throw new OneConnectError("request_failed", e instanceof Error ? e.message : "Scout could not read its seal key."); }
    if (!key) throw new OneConnectError("request_failed", "Scout could not keep the sign-in: nothing would hold the key that seals it.");
    return key;
  };
  /** A pair loads only behind its sign-in marker ("token", made by this app). */
  const load = async (userId: string): Promise<{ tokens: OneConnectTokens; pending: boolean } | null> => {
    const row = (await db.query<{ sealed: string | null; refresh_pending_at: Date | null }>(
      `select t.sealed, t.refresh_pending_at from connect_tokens t
         join connect_users u on u.user_id = t.user_id and u.reference = $2 and u.client_id = $3
       where t.user_id = $1 and t.client_id = $3`, [userId, TOKEN_REFERENCE, clientId])).rows[0];
    if (!row?.sealed) return null;
    const key = await readKey();
    const tokens = key ? unseal(key, userId, row.sealed) : null;
    return tokens ? { tokens, pending: !!row.refresh_pending_at } : null;
  };
  /** A new sign-in: the pair and the sign-in marker together, in one transaction. */
  const writeSignIn = async (userId: string, tokens: OneConnectTokens, connectUserId: string | null): Promise<void> => {
    const sealed = seal(await sealKey(), userId, tokens);
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query(`insert into connect_tokens (user_id, sealed, expires_at, connect_user_id, client_id, ended_at, ended_reason, refresh_pending_at, updated_at)
                     values ($1,$2,$3,$4,$5,null,null,null,now())
                     on conflict (user_id) do update set sealed = excluded.sealed, expires_at = excluded.expires_at, connect_user_id = excluded.connect_user_id,
                       client_id = excluded.client_id, ended_at = null, ended_reason = null, refresh_pending_at = null, updated_at = now()`,
        [userId, sealed, new Date(tokens.expiresAt), connectUserId, clientId]);
      await c.query(`insert into connect_users (user_id, reference, connect_user_id, client_id, updated_at) values ($1,$2,$3,$4,now())
                     on conflict (user_id) do update set reference = excluded.reference, connect_user_id = excluded.connect_user_id, client_id = excluded.client_id, updated_at = now()`,
        [userId, TOKEN_REFERENCE, connectUserId, clientId]);
      await c.query("commit");
    } catch (e) {
      await c.query("rollback").catch(() => {});
      throw e;
    } finally { c.release(); }
  };
  /** A refresh's new pair replaces the pair it rotated, and nothing else: it never makes a sign-in marker. */
  const writeRefresh = async (userId: string, tokens: OneConnectTokens): Promise<void> => {
    const sealed = seal(await sealKey(), userId, tokens);
    const done = await db.query(`update connect_tokens set sealed = $2, expires_at = $3, refresh_pending_at = null, updated_at = now()
                                 where user_id = $1 and sealed is not null and client_id = $4`, [userId, sealed, new Date(tokens.expiresAt), clientId]);
    if (!done.rowCount) throw new OneConnectError("request_failed", "The sign-in changed while it was being refreshed. Nothing was kept from the refresh.");
  };
  const remove = async (userId: string): Promise<void> => {
    await db.query("delete from connect_tokens where user_id = $1", [userId]);
    await db.query("delete from connect_users where user_id = $1 and reference = $2", [userId, TOKEN_REFERENCE]);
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
      if (!failed) return remove(userId);
      // only the pair One declared dead; a newer pair saved meanwhile survives
      const current = await load(userId);
      if (current && current.tokens.refreshToken !== failed.refreshToken) return;
      // kept as an ended record (no tokens), so the sign-in screen can say why once
      await db.query("update connect_tokens set sealed = null, expires_at = null, refresh_pending_at = null, ended_at = now(), ended_reason = 'invalid_grant', updated_at = now() where user_id = $1", [userId]);
      await db.query("delete from connect_users where user_id = $1 and reference = $2", [userId, TOKEN_REFERENCE]);
      log("[scout] connect: One ended a sign-in (revoked, or not used for 30 days); that person is signed out until they sign in again");
    },
    withLock: withUserLock,
    async users() {
      const rows = (await db.query<{ id: string }>(
        `select t.user_id id from connect_tokens t
           join connect_users u on u.user_id = t.user_id and u.reference = $1 and u.client_id = $2
         where t.sealed is not null and t.client_id = $2 and t.user_id <> 'usr_sample'`, [TOKEN_REFERENCE, clientId])).rows;
      return rows.map((r) => r.id);
    },
    async ended(userId) {
      const row = (await db.query<{ sealed: string | null; ended_reason: string | null }>("select sealed, ended_reason from connect_tokens where user_id = $1", [userId])).rows[0];
      return row && !row.sealed && row.ended_reason ? ENDED_MESSAGE : null;
    },
    async beginRefresh(userId) {
      const row = (await db.query<{ p: Date | null }>("select refresh_pending_at p from connect_tokens where user_id = $1", [userId])).rows[0];
      if (row?.p) return false;
      await db.query("update connect_tokens set refresh_pending_at = now() where user_id = $1", [userId]);
      return true;
    },
    async refreshAnswered(userId) {
      await db.query("update connect_tokens set refresh_pending_at = null where user_id = $1", [userId]);
    },
  };
}

/**
 * Moves a sign-in's sealed pair from one Scout person to another (adopt: a browser that signed in
 * joins the person who already owns that One account). Runs inside the caller's transaction. The
 * pair is sealed again under the new id, since the old id is part of the seal.
 */
export async function movePair(c: Q, from: string, to: string, home: string): Promise<void> {
  const row = (await c.query<{ sealed: string | null; expires_at: Date | null; connect_user_id: string | null; client_id: string | null; ended_at: Date | null; ended_reason: string | null }>(
    "select sealed, expires_at, connect_user_id, client_id, ended_at, ended_reason from connect_tokens where user_id = $1", [from])).rows[0];
  if (!row) return;
  let sealed: string | null = null;
  if (row.sealed) {
    const key = await keysFor(home).get();
    const tokens = key ? unseal(key, from, row.sealed) : null;
    if (tokens && key) sealed = seal(key, to, tokens);
  }
  await c.query("delete from connect_tokens where user_id = $1", [to]);
  if (sealed || row.ended_reason) {
    await c.query(`insert into connect_tokens (user_id, sealed, expires_at, connect_user_id, client_id, ended_at, ended_reason, refresh_pending_at, updated_at)
                   values ($1,$2,$3,$4,$5,$6,$7,null,now())`, [to, sealed, sealed ? row.expires_at : null, row.connect_user_id, row.client_id, row.ended_at, row.ended_reason]);
  }
  await c.query("delete from connect_tokens where user_id = $1", [from]);
}

// ---- the token reroute -------------------------------------------------------

interface Scope extends CallScope {
  tokenUrl: string;
  brokerTokenUrl: string;
  pending: Map<string, string>;
  store?: DefaultTokenStore;
  log?: (line: string) => void;
}

/** The same narrow list the broker uses (connect-broker/src/broker.ts). */
export const REFUSED_BEFORE_SPENDING = new Set(["invalid_grant", "invalid_request", "invalid_client", "unauthorized_client", "unsupported_grant_type", "invalid_scope"]);

/**
 * A refresh answer that says the token was not spent: the broker turned it down before calling One
 * (`X-Scout-Broker: refused`), or One itself answered with a definitive OAuth error, which the broker
 * marks `X-Scout-One-Answer: oauth-error`. Everything else leaves the outcome unknown and the mark set.
 */
export const definitiveRefusal = async (answer: Response): Promise<boolean> => {
  const stage = answer.headers.get("X-Scout-Broker");
  if (stage === "refused") return true;
  if (!(stage === "upstream" && answer.headers.get("X-Scout-One-Answer") === "oauth-error" && (answer.status === 400 || answer.status === 401))) return false;
  try {
    const j = (await answer.clone().json()) as { error?: unknown };
    return typeof j.error === "string" && REFUSED_BEFORE_SPENDING.has(j.error);
  } catch { return false; }
};

const scope = new AsyncLocalStorage<Scope>();
let installed = false;
let original: typeof fetch | null = null;
/** For tests: how many token posts went to the broker. */
export const rerouteStats = { rerouted: 0 };

const urlOf = (input: FetchInput): string => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
const methodOf = (input: FetchInput, init?: RequestInit): string => (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();

/**
 * @withone/connect 1.1 posts its two token requests with the global `fetch` to
 * `${oneApiUrl}/oauth/token` and takes no fetch or token URL of its own. So one wrapper goes
 * around the global fetch, and it moves exactly one request: a POST to that exact URL, made while
 * the default client's method is running (an AsyncLocalStorage scope). Any other URL or method,
 * and anything outside that scope (an own app in key mode, a provider call), goes on untouched.
 */
function installReroute(): void {
  if (installed) return;
  installed = true;
  original = globalThis.fetch;
  const passThrough = original;
  globalThis.fetch = async function scoutFetch(input: FetchInput, init?: RequestInit): Promise<Response> {
    const s = scope.getStore();
    if (!s || methodOf(input, init) !== "POST" || urlOf(input) !== s.tokenUrl) return passThrough(input, init);
    const body = init?.body ?? (typeof input === "object" && "body" in input && !(input instanceof URL) ? await (input as Request).text() : undefined);
    const isRefresh = new URLSearchParams(String(body ?? "")).get("grant_type") === "refresh_token";
    // A refresh whose outcome was lost earlier is never sent again: One may have rotated it, and a
    // second use of a rotated token revokes the whole grant. The person signs in again instead.
    if (isRefresh && s.userId && s.store && !(await s.store.beginRefresh(s.userId))) {
      s.log?.("[scout] connect: an earlier refresh did not report back, so its token is not sent again; that person signs in again");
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

/** One refusing the access token itself (its bare "401 Unauthorized", or its JSON error with a correlation id), not a provider's 401. */
function isTokenRefusal(body: string): boolean {
  if (body.trim() === "401 Unauthorized") return true;
  try {
    const j = JSON.parse(body) as { type?: unknown; correlationId?: unknown };
    return typeof j.type === "string" && typeof j.correlationId === "string";
  } catch { return false; }
}

/** A dead grant reads the way key mode says it. */
const asReconnect = (err: unknown): unknown => {
  if (err instanceof OneConnectError && (err.code === "refresh_failed" || err.code === "not_connected")) {
    return new OneConnectError("reconnect_required", "Scout lost its access in One. Sign in with One again.", err.status);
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

/**
 * The token-mode client on Scout's own Connect app. Every method runs inside the reroute scope,
 * and every call on the grant first refreshes a pair that ends within 10 minutes.
 */
export function createDefaultConnect(app: DefaultApp, home: string, opts: { db?: Q; keys?: SealKeySource; log?: (line: string) => void } = {}): DefaultConnect {
  const log = opts.log ?? (() => {});
  const keys = opts.keys ?? keysFor(home);
  const pending = new Map<string, string>();
  const store = createTokenStore(opts.db ?? pool, keys, app.clientId, pending, log, () => scope.getStore());
  // the person's access tokens go to One's production API only
  const oneApiUrl = PROD_ONE_API;
  const raw = createOneConnect({
    mode: "token",
    oneApiUrl,
    clientId: app.clientId,
    clientSecret: PLACEHOLDER_SECRET,
    redirectUri: app.redirectUri,
    permissionSet: app.permissionSet,
    returnTo: "/app",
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
        log(`[scout] connect: refresh put off (${err instanceof OneConnectError ? err.code : "error"}${err instanceof OneConnectError && err.status ? ` ${err.status}` : ""}); the sign-in is kept`);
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
  return { client, app, store, keys, ensureFresh };
}

/** Refreshes every live pair that ends within 10 minutes. A timer runs it while Scout runs. */
export async function refreshAll(dc: DefaultConnect): Promise<{ refreshed: number; signedOut: number; kept: number }> {
  const out = { refreshed: 0, signedOut: 0, kept: 0 };
  for (const userId of await dc.store.users()) {
    const r = await dc.ensureFresh(userId);
    if (r === "refreshed") out.refreshed++;
    else if (r === "signed_out") out.signedOut++;
    else if (r === "kept") out.kept++;
  }
  return out;
}

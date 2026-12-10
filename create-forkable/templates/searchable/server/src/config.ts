// Env for the server (CONTRACT 2), read once from the repo-root .env, then the
// process env. No secret ever lives in .env: `pnpm connect` writes ids only, and
// the client secret and Connect key come from the setup store (Keychain first).

import { config as loadDotenv, parse as parseDotenv } from "dotenv";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dbEngineFromEnv, PGLITE_MEMORY, type DbEngine } from "@searchable/core/db/engine";
import { adoptLegacyEnv, adoptOldHome, assertHomeAllowed, defaultSearchHome, followMovedHome } from "@searchable/core/home";
import { CONNECT_NAMES, type ConnectName, type ConnectStore } from "./connect-store.js";

/** The repo root: server/src/config.ts -> ../.. */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The One Connect redirect URI is registered once, so this port never floats. */
export const DEFAULT_PORT = 52289;
export const DEFAULT_PG_PORT = 55441;

export interface ServerEnv {
  ONE_CLIENT_ID?: string;
  ONE_CLIENT_SECRET?: string;
  ONE_CONNECT_KEY?: string;
  ONE_REDIRECT_URI?: string;
  ONE_PERMISSION_SET?: string;
  ROOT: string;
  PORT: number;
  HOME: string;
  PG_PORT: number;
  DATABASE_URL?: string;
  /** SEARCHABLE_DB: "postgres" (default; embedded, or DATABASE_URL) or "pglite" (docs/PGLITE.md). */
  DB: DbEngine;
  /** SEARCHABLE_PGLITE_DIR: PGlite's folder, default <HOME>/pglite. Ignored when a caller sets its own HOME (tests). */
  PGLITE_DIR?: string;
  PUBLIC_URL: string;
  UI_URL?: string;
  FORCE_KEYWORD: boolean;
  SYNC_CONCURRENCY: number;
  /** Tests: never touch the Keychain. */
  SECRETS?: "keychain" | "file";
  /**
   * Where .env and .env.local live (SEARCHABLE_ENV_DIR). Unset: the repo root plus
   * the shell's ONE_* values. Set: that directory's files only, shell ignored,
   * so a test sees its own Connect ids and never the developer's.
   */
  ENV_DIR?: string;
  /** Pod mode (SEARCHABLE_POD=1, server/src/pod.ts): a One cloud agent with one owner and its Connect values in /secrets. */
  POD?: boolean;
  /** One's API origin (ONE_API_URL). Unset: production. A pod on a dev backend gets it from its entry script. */
  ONE_API_URL?: string;
  /** The pod's internal token (ONE_INTERNAL_TOKEN): One's own calls through its proxy act as the owner. */
  INTERNAL_TOKEN?: string;
  /** The pod's gate token (ONE_GATE_TOKEN): the gate sends it as x-one-gate on requests that passed the password. */
  GATE_TOKEN?: string;
  /**
   * Tests only, never read from the environment: lets the default app use a broker and a One on this
   * computer (plain http). A normal start cannot turn it on (audit 2).
   */
  ALLOW_LOCAL_ONE?: boolean;
  /** SEARCHABLE_CONNECT: which Connect app signs people in. Unset is "auto" (a complete own app wins, else Searchable's). */
  CONNECT: ConnectChoice;
  /** Searchable's own Connect app (connect-broker/public.json, env overrides). Null when the file is missing. */
  DEFAULT_APP: DefaultApp | null;
}

/**
 * Which Connect app signs people in (SEARCHABLE_CONNECT):
 * - "auto" (unset): a complete own app wins, else Searchable's own app.
 * - "default": always Searchable's own Connect app, token mode through the broker. Own-app
 *   values (the client secret, the Connect key) are never read into this process (audit 6.2 #5).
 * - "own": the fork's own Connect app (`pnpm connect`), key mode.
 * - "off": the Acme sample only; no Connect values are read either.
 */
export type ConnectChoice = "auto" | "default" | "own" | "off";
/** What the running server does. "pod" is pod mode (server/src/pod.ts), set by SEARCHABLE_POD. */
export type ConnectMode = "default" | "own" | "off" | "pod";

/** Searchable's own Connect app. None of these is a secret; the client secret lives only on the broker. */
export interface DefaultApp {
  clientId: string;
  /** The broker that adds the client secret to the two token requests. */
  brokerUrl: string;
  /** The one callback registered on the app. */
  redirectUri: string;
}

function expandHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/")) return resolve(os.homedir(), value.slice(2));
  return value;
}

function str(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

let loaded = false;

/**
 * The Connect values that are public ids. The client secret and the Connect key only ever come from
 * the setup store, so they are never read from the shell or an env file into a snapshot (audit 2 Low).
 */
export const PUBLIC_CONNECT_NAMES = ["ONE_CLIENT_ID", "ONE_PERMISSION_SET", "ONE_REDIRECT_URI"] as const satisfies readonly ConnectName[];

/** Public Connect ids the shell itself set, read before .env is loaded into process.env. */
const SHELL_CONNECT: Partial<Record<ConnectName, string>> = Object.fromEntries(
  PUBLIC_CONNECT_NAMES.map((n) => [n, process.env[n]?.trim()]).filter(([, v]) => v),
);

/** What the rename did with ~/.search on this start (adoptOldHome), for the server log. */
export let homeMoveNote: string | null = null;

/** SEARCHABLE_CONNECT, read in plain words. Anything else is refused at start. */
export function parseConnectChoice(raw: string | undefined): ConnectChoice {
  const v = raw?.trim().toLowerCase();
  if (!v || v === "auto") return "auto";
  if (v === "default" || v === "own" || v === "off") return v;
  throw new Error(`SEARCHABLE_CONNECT is "${raw}". Leave it unset (your own app when it is set up, else Searchable's), or use default (always Searchable's own Connect app), own (your app from pnpm connect) or off (the Acme sample only).`);
}

/** Where the default app's two token requests go, and where its access tokens are sent. Pinned (audit 6.2 #2). */
export const PROD_BROKER = "https://searchable.one.new";
export const PROD_ONE_API = "https://api.withone.ai";

/** A plain-http origin on this computer: allowed only for a server a test constructs (ALLOW_LOCAL_ONE). */
function localHttpOrigin(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) && !u.username && !u.password && !u.search && !u.hash && (u.pathname === "/" || u.pathname === "");
  } catch { return false; }
}

/**
 * Why a broker address is refused, or null. Only Searchable's production broker. A broker on this
 * computer only when a test constructs the server with `ALLOW_LOCAL_ONE` (audit 2: no runtime setting
 * can send the code, its verifier or a refresh token to another listener).
 */
export function brokerError(value: string, allowLocal = false): string | null {
  const v = value.replace(/\/+$/, "");
  if (v === PROD_BROKER || (allowLocal && localHttpOrigin(v))) return null;
  return `Searchable's sign-in broker must be ${PROD_BROKER}. It is "${v}". To use another, make your own Connect app (pnpm connect).`;
}

/** Why One's address is refused in default mode, or null. The person's access tokens go there. */
export function oneApiError(value: string | undefined, allowLocal = false): string | null {
  if (!value) return null;
  const v = value.replace(/\/+$/, "");
  if (v === PROD_ONE_API || (allowLocal && localHttpOrigin(v))) return null;
  return `ONE_API_URL must be ${PROD_ONE_API} when Searchable's own Connect app signs people in. It is "${v}".`;
}

/**
 * Searchable's own Connect app: connect-broker/public.json, with SEARCHABLE_CONNECT_CLIENT_ID as an
 * override for the id. The redirect is always this computer's /api/one/callback on the pinned port.
 * Not checked here: the broker is checked only when default mode is chosen (createDefaultConnect),
 * so a damaged public.json never stops own or off from starting (audit 2 Low). Null when there is nothing.
 */
export function readDefaultApp(root: string, port: number, vars: NodeJS.ProcessEnv = process.env): DefaultApp | null {
  let file: { clientId?: unknown; brokerUrl?: unknown } = {};
  try { file = JSON.parse(readFileSync(resolve(root, "connect-broker", "public.json"), "utf8")) as typeof file; } catch { /* a fork may have removed it */ }
  const clientId = vars.SEARCHABLE_CONNECT_CLIENT_ID?.trim() || (typeof file.clientId === "string" ? file.clientId.trim() : "");
  const brokerUrl = (typeof file.brokerUrl === "string" ? file.brokerUrl.trim() : "").replace(/\/+$/, "");
  if (!clientId || !brokerUrl) return null;
  return { clientId, brokerUrl, redirectUri: localRedirectUri(port) };
}

/**
 * The mode the server runs in right now. Read it live: saving an own app on the
 * setup screen moves a "default" server to "own" without a restart.
 */
export function connectModeOf(env: Pick<ServerEnv, "POD" | "CONNECT" | "ONE_CLIENT_ID" | "ONE_CLIENT_SECRET" | "ONE_CONNECT_KEY" | "ONE_REDIRECT_URI">): ConnectMode {
  if (env.POD) return "pod";
  if (env.CONNECT === "off") return "off";
  if (env.CONNECT === "default") return "default";
  if (env.CONNECT === "own" || connectConfigured(env)) return "own";
  return "default";
}

export function loadEnv(overrides: Partial<ServerEnv> = {}): ServerEnv {
  const envDir = overrides.ENV_DIR ?? str("SEARCHABLE_ENV_DIR");
  if (!loaded) {
    loadDotenv({ path: resolve(envDir ? expandHome(envDir) : ROOT, ".env"), quiet: true } as Parameters<typeof loadDotenv>[0]);
    adoptLegacyEnv();
    loaded = true;
  }
  if (overrides.HOME === undefined && str("SEARCHABLE_HOME") === undefined) homeMoveNote = adoptOldHome() ?? homeMoveNote;
  const port = Number(overrides.PORT ?? str("SEARCHABLE_PORT") ?? DEFAULT_PORT);
  const pgPort = Number(overrides.PG_PORT ?? str("SEARCHABLE_PG_PORT") ?? DEFAULT_PG_PORT);
  const p = Number.isFinite(port) && port > 0 ? port : DEFAULT_PORT;
  // throws in plain words for a value it does not know, and for PGlite together with an external database
  const dbChoice = dbEngineFromEnv(process.env, { databaseUrl: overrides.DATABASE_URL ?? str("SEARCHABLE_DATABASE_URL") ?? null });
  const secrets = str("SEARCHABLE_SECRETS");
  const cfg: ServerEnv = {
    ONE_CLIENT_ID: str("ONE_CLIENT_ID"),
    ONE_CLIENT_SECRET: undefined,
    ONE_CONNECT_KEY: undefined,
    ONE_REDIRECT_URI: str("ONE_REDIRECT_URI"),
    ONE_PERMISSION_SET: str("ONE_PERMISSION_SET"),
    ROOT,
    PORT: p,
    HOME: followMovedHome(expandHome(str("SEARCHABLE_HOME") ?? defaultSearchHome())),
    PG_PORT: Number.isFinite(pgPort) && pgPort > 0 ? pgPort : DEFAULT_PG_PORT,
    DATABASE_URL: str("SEARCHABLE_DATABASE_URL"),
    DB: dbChoice.engine,
    PGLITE_DIR: overrides.HOME === undefined && dbChoice.pgliteDir ? (dbChoice.pgliteDir === PGLITE_MEMORY ? PGLITE_MEMORY : resolve(expandHome(dbChoice.pgliteDir))) : undefined,
    PUBLIC_URL: (str("SEARCHABLE_PUBLIC_URL") ?? `http://localhost:${p}`).replace(/\/$/, ""),
    UI_URL: str("SEARCHABLE_UI_URL")?.replace(/\/$/, ""),
    FORCE_KEYWORD: str("SEARCHABLE_FORCE_KEYWORD") === "1",
    SYNC_CONCURRENCY: Math.max(1, Number(str("SEARCHABLE_SYNC_CONCURRENCY") ?? 4) || 4),
    SECRETS: secrets === "file" || secrets === "keychain" ? secrets : undefined,
    ONE_API_URL: str("ONE_API_URL")?.replace(/\/$/, ""),
    INTERNAL_TOKEN: str("ONE_INTERNAL_TOKEN"),
    GATE_TOKEN: str("ONE_GATE_TOKEN"),
    CONNECT: parseConnectChoice(str("SEARCHABLE_CONNECT")),
    DEFAULT_APP: null,
    ...overrides,
    ENV_DIR: envDir ? resolve(expandHome(envDir)) : undefined,
  };
  if (overrides.DEFAULT_APP === undefined) cfg.DEFAULT_APP = readDefaultApp(ROOT, cfg.PORT);
  if (connectPinned(cfg)) {
    for (const n of CONNECT_NAMES) cfg[n] = undefined;
    // an own app's secrets loaded from an env file by mistake leave this process too (a pod reads its key itself)
    if (process.env.SEARCHABLE_POD !== "1") { delete process.env.ONE_CLIENT_SECRET; delete process.env.ONE_CONNECT_KEY; }
  }
  // a test (SEARCHABLE_SMOKE=1) never runs a server on the person's real ~/.searchable
  assertHomeAllowed(cfg.HOME);
  return cfg;
}

export const localRedirectUri = (port: number) => `http://localhost:${port}/api/one/callback`;

export type ConnectValues = Partial<Record<ConnectName, string>>;

/**
 * Connect values in the environment, read fresh: the shell first, then
 * .env.local, then .env (`one connect create` writes .env.local when it exists,
 * else .env). Empty strings count as unset.
 */
export function readConnectEnv(root: string = ROOT, shell: ConnectValues = SHELL_CONNECT): ConnectValues {
  const files: Record<string, string>[] = [];
  for (const name of [".env.local", ".env"]) {
    const path = resolve(root, name);
    if (!existsSync(path)) continue;
    try { files.push(parseDotenv(readFileSync(path, "utf8"))); } catch { /* unreadable */ }
  }
  const out: ConnectValues = {};
  for (const n of PUBLIC_CONNECT_NAMES) {
    const v = [shell[n], ...files.map((f) => f[n])].map((x) => x?.trim()).find((x) => x);
    if (v) out[n] = v;
  }
  return out;
}

/** The Connect ids this server's environment names (ENV_DIR when set, else repo root + shell). */
/**
 * Tests set SEARCHABLE_SMOKE=1. Under it, the repo's own ask and env files are off limits,
 * so a smoke can never change the Connect app a real user approves.
 */
export function assertNotRepoFileUnderTest(file: string): void {
  if (process.env.SEARCHABLE_SMOKE !== "1") return;
  const guarded = ["connect.extra.json", "connect.manifest.json", ".env", ".env.local"].map((f) => resolve(ROOT, f));
  if (guarded.includes(resolve(file))) throw new Error(`A test tried to use the repo's ${file}. Set SEARCHABLE_ENV_DIR to a temp folder.`);
}

export function connectEnvOf(env: Pick<ServerEnv, "ROOT" | "ENV_DIR">): ConnectValues {
  return env.ENV_DIR ? readConnectEnv(env.ENV_DIR, {}) : readConnectEnv(env.ROOT);
}

export interface ConnectResolution {
  values: ConnectValues;
  source: "store" | "env" | null;
  shadowedClientId: string | null;
}

const SECRET_NAMES = ["ONE_CLIENT_SECRET", "ONE_CONNECT_KEY"] as const;

/**
 * One Connect app from two places (Rill's Connect-from-code rule):
 * - .env names a client id: it wins for the ids (and the permission set, which
 *   it may leave out on purpose); each secret comes from the
 *   store only when the store holds the same client id. A different stored app
 *   is reported as shadowed, never used.
 * - Only the store names a client id: every value comes from the store.
 * - Neither: sign-in stays off.
 * Secrets in .env are ignored on purpose: they belong in the store.
 */
export function resolveConnect(env: ConnectValues, stored: ConnectValues, port: number): ConnectResolution {
  const local = localRedirectUri(port);
  if (env.ONE_CLIENT_ID) {
    const match = stored.ONE_CLIENT_ID === env.ONE_CLIENT_ID;
    const values: ConnectValues = {
      ONE_CLIENT_ID: env.ONE_CLIENT_ID,
      // .env is what `one connect create` wrote; an app that asks for everything has no
      // permission set there, so a copy left in the store must not narrow it again
      ONE_PERMISSION_SET: env.ONE_PERMISSION_SET,
      ONE_REDIRECT_URI: env.ONE_REDIRECT_URI ?? (match ? stored.ONE_REDIRECT_URI : undefined) ?? local,
    };
    for (const n of SECRET_NAMES) values[n] = match ? stored[n] : undefined;
    return { values, source: "env", shadowedClientId: stored.ONE_CLIENT_ID && !match ? stored.ONE_CLIENT_ID : null };
  }
  if (stored.ONE_CLIENT_ID) {
    const values: ConnectValues = {};
    for (const n of CONNECT_NAMES) values[n] = stored[n];
    values.ONE_REDIRECT_URI ??= local;
    return { values, source: "store", shadowedClientId: null };
  }
  return { values: {}, source: null, shadowedClientId: null };
}

/** Re-reads .env and the store and writes the one app they agree on into `env`. */
export async function applyStoredConnect(env: ServerEnv, store: ConnectStore, fromEnv?: ConnectValues): Promise<ConnectResolution> {
  // Pinned to Searchable's app, or off: nothing of the own app is read, not even from env files (audit 6.2 #5, audit 2 Low).
  if (connectPinned(env)) {
    for (const name of CONNECT_NAMES) env[name] = undefined;
    return { values: {}, source: null, shadowedClientId: null };
  }
  const r = resolveConnect(fromEnv ?? connectEnvOf(env), await store.values(), env.PORT);
  for (const name of CONNECT_NAMES) env[name] = r.values[name];
  return r;
}

/** SEARCHABLE_CONNECT pins the app (default or off): the own app's values are never read. */
export const connectPinned = (env: Pick<ServerEnv, "CONNECT">): boolean => env.CONNECT === "default" || env.CONNECT === "off";

export function connectConfigured(env: Pick<ServerEnv, "ONE_CLIENT_ID" | "ONE_CLIENT_SECRET" | "ONE_CONNECT_KEY" | "ONE_REDIRECT_URI">): boolean {
  return !!(env.ONE_CLIENT_ID && env.ONE_CLIENT_SECRET && env.ONE_CONNECT_KEY && env.ONE_REDIRECT_URI);
}

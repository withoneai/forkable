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

/** Connect values the shell itself set, read before .env is loaded into process.env. */
const SHELL_CONNECT: Partial<Record<ConnectName, string>> = Object.fromEntries(
  CONNECT_NAMES.map((n) => [n, process.env[n]?.trim()]).filter(([, v]) => v),
);

/** What the rename did with ~/.search on this start (adoptOldHome), for the server log. */
export let homeMoveNote: string | null = null;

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
    ...overrides,
    ENV_DIR: envDir ? resolve(expandHome(envDir)) : undefined,
  };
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
  for (const n of CONNECT_NAMES) {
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
export async function applyStoredConnect(env: ServerEnv, store: ConnectStore, fromEnv: ConnectValues = connectEnvOf(env)): Promise<ConnectResolution> {
  const r = resolveConnect(fromEnv, await store.values(), env.PORT);
  for (const name of CONNECT_NAMES) env[name] = r.values[name];
  return r;
}

export function connectConfigured(env: Pick<ServerEnv, "ONE_CLIENT_ID" | "ONE_CLIENT_SECRET" | "ONE_CONNECT_KEY" | "ONE_REDIRECT_URI">): boolean {
  return !!(env.ONE_CLIENT_ID && env.ONE_CLIENT_SECRET && env.ONE_CONNECT_KEY && env.ONE_REDIRECT_URI);
}

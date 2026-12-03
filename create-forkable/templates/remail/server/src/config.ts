import { config as loadDotenv, parse as parseDotenv } from "dotenv";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { one, type RemailEnv } from "@remail/core";
import { CONNECT_NAMES, type ConnectName, type ConnectStore } from "./connect-store.js";

/** The repo root: server/src/config.ts -> ../.. */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The One Connect redirect URI is registered once, so this port never floats. */
export const DEFAULT_PORT = 51789;
/** 55432 belongs to another app on a dev machine; Remail uses its own. */
export const DEFAULT_PG_PORT = 55439;

export interface ServerEnv extends RemailEnv {
  PORT: number;
  HOME: string;
  DATABASE_URL?: string;
  PG_PORT: number;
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

/** The Connect values the shell itself set, read before .env is loaded into process.env. */
const SHELL_CONNECT: Partial<Record<ConnectName, string>> = Object.fromEntries(
  CONNECT_NAMES.map((n) => [n, process.env[n]?.trim()]).filter(([, v]) => v),
);

/** Reads .env from the repo root once, then builds the env the core and the server share. */
export function loadEnv(overrides: Partial<ServerEnv> = {}): ServerEnv {
  if (!loaded) {
    loadDotenv({ path: resolve(ROOT, ".env") });
    loaded = true;
  }
  const home = resolve(expandHome(str("REMAIL_HOME") ?? "~/.remail"));
  const port = Number(str("REMAIL_PORT") ?? DEFAULT_PORT);
  const pgPort = Number(str("REMAIL_PG_PORT") ?? DEFAULT_PG_PORT);
  return {
    ONE_CLIENT_ID: str("ONE_CLIENT_ID"),
    ONE_CLIENT_SECRET: str("ONE_CLIENT_SECRET"),
    ONE_CONNECT_KEY: str("ONE_CONNECT_KEY"),
    ONE_REDIRECT_URI: str("ONE_REDIRECT_URI"),
    ONE_PERMISSION_SET: str("ONE_PERMISSION_SET"),
    AI_ENGINE: str("AI_ENGINE"),
    AI_PROVIDER: str("AI_PROVIDER"),
    AI_MODEL: str("AI_MODEL"),
    JEV_MODEL: str("JEV_MODEL"),
    RECORD: str("RECORD"),
    LOCAL: true,
    ROOT,
    PORT: Number.isFinite(port) && port > 0 ? port : DEFAULT_PORT,
    HOME: home,
    DATABASE_URL: str("DATABASE_URL"),
    PG_PORT: Number.isFinite(pgPort) && pgPort > 0 ? pgPort : DEFAULT_PG_PORT,
    ...overrides,
  };
}

/** The redirect URI local mode registers: the pinned port, never a floating one. */
export const localRedirectUri = (port: number) => `http://localhost:${port}/api/one/callback`;

export type ConnectValues = Partial<Record<ConnectName, string>>;

/**
 * The Connect values in the environment, read fresh: the shell first, then
 * .env.local, then .env (`one connect create` writes to .env.local when it
 * exists, else .env). Empty strings count as unset: the CLI writes empty
 * `ONE_CLIENT_SECRET=` and `ONE_CONNECT_KEY=` lines for a new app.
 */
export function readConnectEnv(root: string = ROOT, shell: ConnectValues = SHELL_CONNECT): ConnectValues {
  const files: Record<string, string>[] = [];
  for (const name of [".env.local", ".env"]) {
    const path = resolve(root, name);
    if (!existsSync(path)) continue;
    try {
      files.push(parseDotenv(readFileSync(path, "utf8")));
    } catch {
      /* unreadable: skip it */
    }
  }
  const out: ConnectValues = {};
  for (const n of CONNECT_NAMES) {
    const v = [shell[n], ...files.map((f) => f[n])].map((x) => x?.trim()).find((x) => x);
    if (v) out[n] = v;
  }
  return out;
}

export interface ConnectResolution {
  values: ConnectValues;
  /** Where the ids come from: "env" when .env names a client id, "store" when only the setup screen does. */
  source: "store" | "env" | null;
  /** A different app's client id is saved in the store and is not used. */
  shadowedClientId: string | null;
}

const SECRET_NAMES = ["ONE_CLIENT_SECRET", "ONE_CONNECT_KEY"] as const;

/**
 * One Connect app from two places, the environment (.env, which
 * `pnpm connect` writes) and the setup screen's store (Keychain first).
 *
 * - .env names a client id: that app wins for the ids (client id,
 *   permission set, redirect URI). Each secret comes from the store only if
 *   the store holds the same client id, else from .env. A different app in
 *   the store is reported as shadowed, never used, so an old Keychain app
 *   never hides a newer .env app.
 * - Only the store names a client id: every value comes from the store, so
 *   a pasted app's id never pairs with an old secret left in .env.
 * - Neither: whatever the environment has (sign-in stays off).
 */
export function resolveConnect(env: ConnectValues, stored: ConnectValues, port: number): ConnectResolution {
  const local = localRedirectUri(port);
  if (env.ONE_CLIENT_ID) {
    const match = stored.ONE_CLIENT_ID === env.ONE_CLIENT_ID;
    const values: ConnectValues = {
      ONE_CLIENT_ID: env.ONE_CLIENT_ID,
      ONE_PERMISSION_SET: env.ONE_PERMISSION_SET ?? (match ? stored.ONE_PERMISSION_SET : undefined),
      ONE_REDIRECT_URI: env.ONE_REDIRECT_URI ?? (match ? stored.ONE_REDIRECT_URI : undefined) ?? local,
    };
    for (const n of SECRET_NAMES) values[n] = (match ? stored[n] : undefined) ?? env[n];
    return { values, source: "env", shadowedClientId: stored.ONE_CLIENT_ID && !match ? stored.ONE_CLIENT_ID : null };
  }
  if (stored.ONE_CLIENT_ID) {
    const values: ConnectValues = {};
    for (const n of CONNECT_NAMES) values[n] = stored[n];
    values.ONE_REDIRECT_URI ??= local;
    return { values, source: "store", shadowedClientId: null };
  }
  return { values: { ...env }, source: null, shadowedClientId: null };
}

/**
 * Re-reads the environment and the store, then writes the one app they agree
 * on into `env` for the Connect client. Safe to call again at any time.
 */
export async function applyStoredConnect(env: ServerEnv, store: ConnectStore, fromEnv: ConnectValues = readConnectEnv(env.ROOT)): Promise<ConnectResolution> {
  const r = resolveConnect(fromEnv, await store.values(), env.PORT);
  for (const name of CONNECT_NAMES) env[name] = r.values[name];
  if (r.source === null && connectConfigured(env)) r.source = "env";
  return r;
}

/** Which Connect-related env vars are set, for the banner and GET /me. */
export function connectConfigured(env: RemailEnv): boolean {
  return !!(env.ONE_CLIENT_ID && env.ONE_CLIENT_SECRET && env.ONE_CONNECT_KEY && env.ONE_REDIRECT_URI);
}

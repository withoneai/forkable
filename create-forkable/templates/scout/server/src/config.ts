// Where Scout keeps things and which Connect app signs people in.
//
// Ports are pinned so the Connect redirect URI never floats:
//   server  http://localhost:52390   (API, Sign in with One callback)
//   ui      http://localhost:5690    (Vite, proxies /api to the server)
//   mcp     http://localhost:52390/mcp  (for AI apps; the CLI and `pnpm scout mcp` use it too)
//
// Two Connect apps can sign people in (SCOUT_CONNECT picks, see connectModeOf):
//   default  Scout's own Connect app (connect-broker/public.json), token mode. Nothing to set up.
//   own      your own Connect app (`pnpm connect`), key mode: Connect key + each person's cu_ id.
// No secret ever lives in .env: .env holds the own app's public ids only. Its client secret and
// Connect key are pasted on /setup/connect and kept in the macOS Keychain (or a 0600 file).

import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = process.env.SCOUT_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const HOME = process.env.SCOUT_HOME ?? resolve(os.homedir(), ".scout");
/** The port Scout's own Connect app has registered. Sign-in on Scout's app only works here. */
export const DEFAULT_PORT = 52390;
export const PORT = Number(process.env.SCOUT_PORT ?? DEFAULT_PORT);
export const UI_URL = process.env.SCOUT_UI_URL ?? "http://localhost:5690";
export const PG_PORT = Number(process.env.SCOUT_PG_PORT ?? 55490);
export const VERSION = "0.7.0";
/** The callback on this computer, always on the port Scout really listens on. */
export const localRedirectUri = () => `http://localhost:${PORT}/api/one/callback`;

/** One's API. Every call on a person's grant goes here, from this computer. */
export const PROD_ONE_API = "https://api.withone.ai";
/** Scout's sign-in broker: only the code exchange and the refresh go here (connect-broker/). */
export const PROD_BROKER = "https://scout.one.new";

/**
 * Which Connect app signs people in (SCOUT_CONNECT):
 * - "auto" (unset): your own app once it is complete, else Scout's own app.
 * - "default": always Scout's own Connect app (token mode through the broker). Your own app's
 *   values are never read.
 * - "own": your own Connect app (`pnpm connect`), key mode.
 * - "off": no sign-in.
 */
export type ConnectChoice = "auto" | "default" | "own" | "off";
/** What the running server does now. */
export type ConnectMode = "default" | "own" | "off";

export function parseConnectChoice(raw: string | undefined): ConnectChoice {
  const v = raw?.trim().toLowerCase();
  if (!v || v === "auto") return "auto";
  if (v === "default" || v === "own" || v === "off") return v;
  throw new Error(`SCOUT_CONNECT is "${raw}". Leave it unset (your own app when it is set up, else Scout's), or use default (always Scout's own Connect app), own (your app from pnpm connect) or off (no sign-in).`);
}
export const CONNECT_CHOICE: ConnectChoice = parseConnectChoice(process.env.SCOUT_CONNECT);

/** Scout's own Connect app. None of these is a secret: the client secret lives only on the broker. */
export interface DefaultApp {
  clientId: string;
  /** What the app asks for (the 8 apps in one.connect.ts). Public: it is in the authorize URL. */
  permissionSet?: string;
  /** The broker that adds the client secret to the two token requests. */
  brokerUrl: string;
  /** This computer's callback. Registered on the app for port 52390 only. */
  redirectUri: string;
  /** True when SCOUT_BROKER_URL moved the broker (testing a temporary one). */
  brokerOverridden: boolean;
}

/** An https origin, or plain http on this computer. Nothing else may receive a code or a refresh token. */
export function brokerError(value: string): string | null {
  try {
    const u = new URL(value);
    const local = u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    if (!(u.protocol === "https:" || local)) return `SCOUT_BROKER_URL must be https (or http on this computer). It is "${value}".`;
    if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return `SCOUT_BROKER_URL must be an origin only, like ${PROD_BROKER}. It is "${value}".`;
    return null;
  } catch {
    return `SCOUT_BROKER_URL is not an address: "${value}".`;
  }
}

/**
 * Scout's own Connect app: connect-broker/public.json. SCOUT_BROKER_URL moves the broker, for
 * development only (a temporary broker under test). Null when the file is missing or damaged.
 */
export function readDefaultApp(root: string = ROOT, vars: NodeJS.ProcessEnv = process.env): DefaultApp | null {
  let file: { clientId?: unknown; brokerUrl?: unknown; permissionSet?: unknown } = {};
  try { file = JSON.parse(readFileSync(resolve(root, "connect-broker", "public.json"), "utf8")) as typeof file; } catch { /* a fork may have removed it */ }
  const clientId = typeof file.clientId === "string" ? file.clientId.trim() : "";
  const override = vars.SCOUT_BROKER_URL?.trim().replace(/\/+$/, "");
  const brokerUrl = (override || (typeof file.brokerUrl === "string" ? file.brokerUrl.trim() : "")).replace(/\/+$/, "");
  if (!clientId || !brokerUrl) return null;
  const permissionSet = typeof file.permissionSet === "string" && file.permissionSet.trim() ? file.permissionSet.trim() : undefined;
  return { clientId, permissionSet, brokerUrl, redirectUri: localRedirectUri(), brokerOverridden: !!override };
}

export const CONNECT_ENV_NAMES = ["ONE_CLIENT_ID", "ONE_CLIENT_SECRET", "ONE_CONNECT_KEY", "ONE_PERMISSION_SET", "ONE_REDIRECT_URI"] as const;
export type ConnectEnvName = (typeof CONNECT_ENV_NAMES)[number];
/** The own app's values that are public ids. Only these are read from .env or the shell. */
export const PUBLIC_CONNECT_NAMES = ["ONE_CLIENT_ID", "ONE_PERMISSION_SET", "ONE_REDIRECT_URI"] as const;
const SECRET_NAMES = ["ONE_CLIENT_SECRET", "ONE_CONNECT_KEY"] as const;

/** .env at the repo root, read fresh each time (the CLI rewrites it after approval). */
export function readDotEnv(): Record<string, string> {
  const file = resolve(ROOT, ".env");
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2]!;
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (v) out[m[1]!] = v;
  }
  return out;
}

/** Secret names found in .env or the shell. They are ignored (they belong on /setup/connect); the server says so once. */
export function secretsInEnv(): string[] {
  const file = readDotEnv();
  return SECRET_NAMES.filter((n) => process.env[n] || file[n]);
}

/** The own app's public ids: the shell wins over .env, so CI and shells can override. Never a secret. */
export function connectEnv(): Partial<Record<ConnectEnvName, string>> {
  const file = readDotEnv();
  const out: Partial<Record<ConnectEnvName, string>> = {};
  for (const n of PUBLIC_CONNECT_NAMES) {
    const v = process.env[n]?.trim() || file[n];
    if (v) out[n] = v;
  }
  return out;
}

export type ConnectValues = Partial<Record<ConnectEnvName, string>>;

/**
 * The own Connect app from two places (Searchable's resolveConnect):
 * - .env names a client id: it wins for the ids; each secret comes from the store only when the
 *   store holds the same client id. A different stored app is never used.
 * - Only the store names a client id: every value comes from the store.
 * - Neither: no own app.
 */
export function resolveConnect(env: ConnectValues, stored: ConnectValues): ConnectValues {
  if (env.ONE_CLIENT_ID) {
    const match = stored.ONE_CLIENT_ID === env.ONE_CLIENT_ID;
    const values: ConnectValues = {
      ONE_CLIENT_ID: env.ONE_CLIENT_ID,
      ONE_PERMISSION_SET: env.ONE_PERMISSION_SET ?? (match ? stored.ONE_PERMISSION_SET : undefined),
      ONE_REDIRECT_URI: env.ONE_REDIRECT_URI ?? (match ? stored.ONE_REDIRECT_URI : undefined) ?? localRedirectUri(),
    };
    for (const n of SECRET_NAMES) values[n] = match ? stored[n] : undefined;
    return values;
  }
  if (stored.ONE_CLIENT_ID) return { ...stored, ONE_REDIRECT_URI: stored.ONE_REDIRECT_URI ?? localRedirectUri() };
  return {};
}

/** Every value an own app needs to sign people in (key mode). */
export function connectConfigured(v: ConnectValues): boolean {
  return !!(v.ONE_CLIENT_ID && v.ONE_CLIENT_SECRET && v.ONE_CONNECT_KEY && v.ONE_REDIRECT_URI);
}

/**
 * The mode the server runs in right now. Read it live: saving an own app on the setup screen moves
 * an "auto" server from default to own without a restart.
 */
export function connectModeOf(choice: ConnectChoice, own: ConnectValues): ConnectMode {
  if (choice === "off") return "off";
  if (choice === "default") return "default";
  if (choice === "own" || connectConfigured(own)) return "own";
  return "default";
}

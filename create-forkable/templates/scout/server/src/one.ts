// Every call Scout makes to an app goes through here, on the signed-in person's own Connect grant,
// from this computer straight to One's passthrough API (https://api.withone.ai). One adds that
// person's own Exa or Apollo key, checks the grant and returns the app's answer unchanged.
//
// default (Scout's own Connect app, token mode): the person's own access token (default-connect.ts).
// own (your own Connect app, key mode): your Connect key and the person's cu_ id.
// Both go through @withone/connect's runAction. No ONE_SECRET, no CLI, no MCP, no server in between.

import type { OneConnectClient } from "@withone/connect/server";
import { q } from "./db.js";

export interface Connection { platform: string; key: string; title: string; access: string; account: string | null }
export interface CallInput {
  platform: string; actionId: string; label: string; body?: unknown; query?: Record<string, string | string[]>;
  /** For an action One looks up by method and path: the catalog's method and path, `{{placeholders}}` filled from pathParams. */
  method?: string; path?: string; pathParams?: Record<string, string | number>;
}
export interface CallResult { ok: boolean; status: number; data: unknown; error: string | null; blocked: boolean }

let oneConnect: OneConnectClient | null = null;
export const setOneConnect = (c: OneConnectClient | null) => { oneConnect = c; };
export const getOneConnect = () => oneConnect;

/** Apps the person granted, newest list each time (consent can change any minute). */
export async function connections(userId: string): Promise<Connection[]> {
  if (!oneConnect) return [];
  const list = await oneConnect.listConnections(userId);
  return list.map((c) => ({ platform: c.platform, key: c.key, title: titleOf(c.platform), access: accessLabel(c.access), account: c.name ?? null }));
}

/** One's access policy for a connection, in words. */
export function accessLabel(a: unknown): string {
  const x = (a ?? {}) as { policy?: string; level?: string; methods?: string[]; access?: string[]; actions?: unknown[] };
  if (x.level === "read-only") return "Read only";
  if (x.level === "read-write") return "Read and write";
  if (x.policy === "full" || x.level === "full") return "Full access";
  if (x.policy === "methods") {
    const lv = x.access ?? (x.methods ?? []).map((m) => (m === "GET" ? "read" : m === "DELETE" ? "delete" : "write"));
    if (lv.every((l) => l === "read")) return "Read only";
    return lv.includes("delete") ? "Full access" : "Read and write";
  }
  if (x.policy === "actions") return `${x.actions?.length ?? 0} chosen actions`;
  return "Read only";
}

const TITLES: Record<string, string> = { exa: "Exa", firecrawl: "Firecrawl", apollo: "Apollo", hunter: "Hunter", "zero-bounce": "ZeroBounce", "never-bounce": "NeverBounce", hubspot: "HubSpot", "google-sheets": "Google Sheets", attio: "Attio" };
export const titleOf = (p: string) => TITLES[p] ?? p.split("-").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");

/** One action, logged to the calls table (the Activity screen). */
export async function call(userId: string, runId: string | null, conn: Connection, input: CallInput): Promise<CallResult> {
  const t0 = Date.now();
  let res: CallResult;
  try {
    res = await callConnect(userId, conn, input);
  } catch (err) {
    res = { ok: false, status: 0, data: null, error: err instanceof Error ? err.message : String(err), blocked: false };
  }
  const ms = Date.now() - t0;
  await q("insert into calls (user_id, run_id, platform, action, status, ok, ms, note, connection_key) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [
    userId, runId, conn.platform, input.label, res.status, res.ok, ms, res.error ? res.error.slice(0, 2000) : null, conn.key,
  ]).catch(() => {});
  return res;
}

const CALL_TIMEOUT_MS = 150_000;

async function callConnect(userId: string, conn: Connection, input: CallInput): Promise<CallResult> {
  if (!oneConnect) return { ok: false, status: 0, data: null, error: "Sign in with One is not set up.", blocked: false };
  // A page that hangs (some sites keep Firecrawl busy for 5 minutes) is given up after 150 seconds,
  // so one slow site never holds a whole run.
  let timer: NodeJS.Timeout | undefined;
  const r = await Promise.race([
    oneConnect.runAction(userId, { connectionKey: conn.key, actionId: input.actionId, body: input.body, query: input.query,
      ...(input.method ? { method: input.method } : {}), ...(input.path ? { path: input.path, pathParams: input.pathParams } : {}) }),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${conn.platform} did not answer in 150 seconds`)), CALL_TIMEOUT_MS); }),
  ]).finally(() => clearTimeout(timer));
  const error = r.ok ? null : r.blockedByGrant ? "Outside what you allowed Scout to do." : providerError(r.data) ?? `${conn.platform} answered ${r.status}`;
  return { ok: r.ok, status: r.status, data: r.data, error, blocked: r.blockedByGrant };
}

/** The provider's own words, when it said something. */
function providerError(data: unknown): string | null {
  if (!data) return null;
  if (typeof data === "string") return data.slice(0, 300);
  const d = data as Record<string, unknown>;
  const e = d.error ?? d.message ?? (d.errors as { details?: string }[] | undefined)?.[0]?.details;
  return typeof e === "string" ? e.slice(0, 300) : null;
}

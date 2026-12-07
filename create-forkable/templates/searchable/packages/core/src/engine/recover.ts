// Sources One refused (audit E-03, D2). A refusal never parks a source for good:
// - it is tried again with backoff (1 h, 6 h, 24 h, then daily),
// - the 10-minute connection check retries it at once when its connection in One
//   changed (a re-grant, a reconnect, a new connection key for the same account),
// - a new sign-in retries it at once (ensureSources).
// A reconnect in One can hand back a new connection key for the same account, so
// sources are matched to the grant by platform and account, never by key alone.

import { and, eq, inArray } from "drizzle-orm";
import type { GrantedConnection, SourceError, SourceStatus } from "../contract.js";
import type { EngineCtx } from "../ctx.js";
import { sources } from "../db/schema.js";
import { forgetGrant, grantedConnections } from "../one.js";
import { AI_PLATFORMS } from "../platforms.js";

const HOUR = 3_600_000;
export const REFUSED_BACKOFF_MS = [HOUR, 6 * HOUR, 24 * HOUR] as const;
export const REFUSED: SourceStatus[] = ["auth_needed", "grant_blocked"];

/** How long a refused source waits before it tries again, by how many times in a row it was refused. */
export function refusedDelay(failures: number): number {
  const i = Math.max(1, failures) - 1;
  return REFUSED_BACKOFF_MS[Math.min(i, REFUSED_BACKOFF_MS.length - 1)]!;
}

/** What One says about a source's connection now: a change means the person did something in One. */
export function grantSignature(c: GrantedConnection | null | undefined): string {
  if (!c) return "absent";
  return `${c.key}|${JSON.stringify(c.access ?? null)}`;
}

type SourceRow = typeof sources.$inferSelect;
const lower = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/**
 * The connection in the grant this source reads: its own key, else the same platform and account
 * (the address the source learned, or the connection title), else the only connection of that
 * platform when no other source of the person already reads it.
 */
export function matchConnection(s: Pick<SourceRow, "platform" | "connectionKey" | "connectionLabel" | "accountVars">, conns: GrantedConnection[], taken: Set<string> = new Set()): GrantedConnection | null {
  const same = conns.filter((c) => c.platform === s.platform);
  const byKey = same.find((c) => c.key === s.connectionKey);
  if (byKey) return byKey;
  const names = new Set([lower(s.connectionLabel), ...Object.values(s.accountVars ?? {}).filter((v): v is string => typeof v === "string").map(lower)].filter((x) => x.includes("@") || x.length > 2));
  const byAccount = same.filter((c) => names.has(lower(c.title)) || names.has(lower(c.name)));
  if (byAccount.length === 1) return byAccount[0]!;
  const free = same.filter((c) => !taken.has(c.key));
  return same.length === 1 && free.length === 1 ? free[0]! : null;
}

/**
 * Moves sources whose connection key is no longer in the grant onto the connection that now holds
 * the same account. Returns the ids it moved. Never makes a second source for one account.
 */
export async function rekeySources(ctx: EngineCtx, userId: string, conns: GrantedConnection[]): Promise<string[]> {
  const real = conns.filter((c) => !AI_PLATFORMS.has(c.platform));
  if (!real.length) return [];
  const mine = await ctx.db.select().from(sources).where(and(eq(sources.userId, userId), eq(sources.mode, "connect")));
  const keys = new Set(real.map((c) => c.key));
  const taken = new Set(mine.filter((s) => keys.has(s.connectionKey)).map((s) => s.connectionKey));
  const moved: string[] = [];
  // every source on one old key moves together, to one new key
  const byOld = new Map<string, SourceRow[]>();
  for (const s of mine) if (!keys.has(s.connectionKey) && s.status !== "awaiting_grant") byOld.set(s.connectionKey, [...(byOld.get(s.connectionKey) ?? []), s]);
  for (const [oldKey, group] of byOld) {
    const c = matchConnection(group[0]!, real, taken);
    if (!c) continue;
    for (const s of group) {
      const [clash] = await ctx.db.select({ id: sources.id }).from(sources).where(and(eq(sources.userId, userId), eq(sources.connectionKey, c.key), eq(sources.profileId, s.profileId)));
      if (clash) { ctx.log(`source ${s.id} (${s.platform}) matches ${c.key}, which already has its own copy; left as it is`); continue; }
      await ctx.db.update(sources).set({ connectionKey: c.key }).where(eq(sources.id, s.id));
      moved.push(s.id);
    }
    taken.add(c.key);
    ctx.log(`${group.length} ${group[0]!.platform} source(s) moved from a connection One replaced (${oldKey.slice(0, 12)}...) to its new one`);
  }
  return moved;
}

/** The grant signature to store on a refused source's last error, best effort. */
export async function refusalSignature(ctx: EngineCtx, s: Pick<SourceRow, "userId" | "platform" | "connectionKey" | "connectionLabel" | "accountVars" | "mode">): Promise<string | undefined> {
  if (s.mode !== "connect" || !ctx.oneConnect) return undefined;
  try {
    forgetGrant(s.userId);
    return grantSignature(matchConnection(s, await grantedConnections(ctx.oneConnect, s.userId)));
  } catch { return "unreachable"; }
}

/**
 * The 10-minute check for one person: re-key moved connections, then queue at once every refused
 * source whose connection in One changed since it was refused. Returns the ids to run now.
 */
export async function recheckRefused(ctx: EngineCtx, userId: string): Promise<string[]> {
  const refused = await ctx.db.select().from(sources).where(and(eq(sources.userId, userId), eq(sources.mode, "connect"), inArray(sources.status, REFUSED)));
  if (!refused.length || !ctx.oneConnect) return [];
  forgetGrant(userId);
  let conns: GrantedConnection[];
  try { conns = await grantedConnections(ctx.oneConnect, userId); } catch { return []; /* the whole sign-in is gone: a new sign-in retries them */ }
  const moved = new Set(await rekeySources(ctx, userId, conns));
  const now = ctx.now();
  const out: string[] = [];
  const rows = await ctx.db.select().from(sources).where(inArray(sources.id, refused.map((r) => r.id)));
  for (const s of rows) {
    const sig = grantSignature(matchConnection(s, conns));
    const before = (s.lastError as (SourceError & { grantSig?: string }) | null)?.grantSig;
    if (!moved.has(s.id) && (sig === before || sig === "absent")) continue;
    await ctx.db.update(sources).set({ nextRunAt: now, retryAt: now, lastError: s.lastError ? { ...s.lastError, grantSig: sig } as SourceError : null }).where(eq(sources.id, s.id));
    out.push(s.id);
  }
  return out;
}

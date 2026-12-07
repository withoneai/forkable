// Every platform call goes through here (SPEC 12, CONTRACT 5): on the user's Connect grant,
// or on the sample world's fixture transport. One ledger row per call (or an indexer rollup).

import { OneConnectError } from "@withone/connect/server";
import type { CallInput, GrantAccess, GrantedConnection, LedgerRow, RawCallResult } from "./contract.js";
import type { CallCtx, OneConnectKeyClient } from "./ctx.js";
import { BlockedByGrant, HttpError, NotConnected, SampleActionLive, UnresolvedAction } from "./errors.js";
import { recordLedger, toLedgerRow, type LedgerInsert } from "./ledger.js";
import { AI_PLATFORMS } from "./platforms.js";
import { newId } from "./ids.js";
import { ensurePlan, fromRateLimit, OneBudgetDeadline, OneQuotaHeld, priorityFor, type Budget } from "./one-budget.js";

/** A One call that took longer than its time limit: treated like a network error (E-25). */
export class OneTimeout extends Error {
  constructor(public ms: number) { super(`One did not answer within ${Math.round(ms / 1000)} s`); }
}

/** Time limits for one call: a person waits on it (30 s), or background work (90 s). @withone/connect 0.24 takes no AbortSignal, so it is a race. */
export const ONE_TIMEOUT_MS = { now: 30_000, background: 90_000 } as const;

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  const timer = new Promise<never>((_, reject) => { t = setTimeout(() => reject(new OneTimeout(ms)), ms); t.unref?.(); });
  return Promise.race([p, timer]).finally(() => clearTimeout(t));
}
import { countOneCall } from "./one-usage.js";
import { eq } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { oneBudgetState } from "./db/schema.js";
import { getSettings } from "./settings.js";
import { checkRead, NotReadAction } from "./read-guard.js";

/** The write Searchable never has: the Access receipt attempts it and One declines. */
export const RECEIPT_ACTION = {
  platform: "gmail",
  actionId: "conn_mod_def::GJ3ocgKltKQ::s8UCfiDLSaO9w9oPU32TYA",
  method: "DELETE" as const,
  path: "/users/{{userId}}/messages/{{id}}",
};

const grantCache = new Map<string, { at: number; list: GrantedConnection[] }>();
const GRANT_TTL_MS = 60_000;

export async function grantedConnections(oneConnect: OneConnectKeyClient | null, userId: string): Promise<GrantedConnection[]> {
  if (!oneConnect) return [];
  const hit = grantCache.get(userId);
  if (hit && Date.now() - hit.at < GRANT_TTL_MS) return hit.list;
  let list: GrantedConnection[] = [];
  try {
    if (await withTimeout(oneConnect.isConnected(userId), 15_000)) {
      list = (await withTimeout(oneConnect.listConnections(userId), 15_000)).map((c) => ({ key: c.key, platform: c.platform, name: c.name, title: c.title, image: c.image, access: c.access as GrantAccess }));
    }
  } catch (e) {
    if (e instanceof OneConnectError && e.code === "reconnect_required") throw e;
  }
  grantCache.set(userId, { at: Date.now(), list });
  return list;
}

export function forgetGrant(userId: string): void {
  grantCache.delete(userId);
}

export function fillPath(path: string, params?: Record<string, string>): string {
  return path.replace(/\{\{\s*(\w+)\s*\}\}|\{(\w+)\}/g, (_m, a?: string, b?: string) => encodeURIComponent(String(params?.[(a ?? b)!] ?? "")));
}

/** One serves these itself (paths under /v1/<platform>/, tag "custom"): the connection key goes in the body. */
export function isOneServed(path: string): boolean {
  return /^\/v1\/(gmail|google-calendar|outlook-mail|slack)\//.test(path);
}

async function connectionFor(ctx: CallCtx, platform: string): Promise<string | null> {
  if (ctx.connectionKey && !AI_PLATFORMS.has(platform)) return ctx.connectionKey;
  const list = await grantedConnections(ctx.oneConnect, ctx.userId);
  return list.find((c) => c.platform === platform)?.key ?? ctx.connectionKey ?? null;
}

function parseRetryAfter(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const s = String(v);
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * 1000);
  const d = Date.parse(s);
  return Number.isNaN(d) ? null : Math.max(0, d - Date.now());
}

/** Retry-After hints a response body may carry (Slack's retry_after, Graph's retryAfterSeconds). runAction exposes no headers (0.19.0). */
function retryAfterFrom(data: unknown): number | null {
  if (!data || typeof data !== "object") return null;
  const o = data as Record<string, unknown>;
  const h = (o.headers ?? {}) as Record<string, unknown>;
  return parseRetryAfter(o.retryAfter ?? o.retry_after ?? o["Retry-After"] ?? h["retry-after"] ?? h["Retry-After"] ?? (o.error as Record<string, unknown> | undefined)?.retryAfterSeconds);
}

async function send(ctx: CallCtx, input: CallInput<unknown, unknown>): Promise<Omit<RawCallResult, "ms" | "ledgerId"> & { note: string | null; error: unknown }> {
  const base = { status: 0, ok: false, data: null as unknown, blockedByGrant: false, refusal: null as RawCallResult["refusal"], retryAfterMs: null as number | null, note: null as string | null, error: null as unknown };
  if (input.actionId.startsWith("TBD:")) return { ...base, note: "unresolved action", error: new UnresolvedAction(input.actionId) };
  if (ctx.mode === "fixture") {
    if (!ctx.transport) return { ...base, note: "no sample world", error: new Error("fixture mode without a transport") };
    if (input.level === "write") return { ...base, status: 403, blockedByGrant: true, refusal: "grant", data: { error: "not in grant" }, note: "outside the grant" };
    const refused = await checkRead(ctx, { actionId: input.actionId, platform: input.platform, body: input.body });
    if (refused) return { ...base, note: "refused by Searchable: it only reads", error: refused };
    const a = await ctx.transport.answer({ actionId: input.actionId, connectionKey: ctx.connectionKey ?? null, method: input.method, path: input.path, pathParams: input.pathParams, query: input.query, body: input.body, platform: input.platform, fixtureKey: input.fixtureKey, cursor: input.cursor ?? null, partition: input.partition ?? null, delta: input.delta ?? null });
    const ok = a.status >= 200 && a.status < 300 && !a.blockedByGrant;
    return { ...base, status: a.status, ok, data: a.data, blockedByGrant: !!a.blockedByGrant, refusal: a.refusal ?? (a.blockedByGrant ? "grant" : null), retryAfterMs: retryAfterFrom(a.data), note: ok ? null : a.blockedByGrant ? "outside the grant" : `fixture answered ${a.status}` };
  }
  if (input.actionId.startsWith("sample::")) return { ...base, note: "sample action", error: new SampleActionLive(input.actionId) };
  if (!ctx.oneConnect) return { ...base, note: "Connect is not configured", error: new NotConnected(input.platform) };
  // Searchable reads only (E-07): a write is never sent on a real account, and every read is checked.
  if (input.level !== "read") return { ...base, note: "refused by Searchable: it only reads", error: new NotReadAction(input.actionId, input.platform, "Searchable never sends a change on a real account.") };
  const refusedLive = await checkRead(ctx, { actionId: input.actionId, platform: input.platform, body: input.body });
  if (refusedLive) return { ...base, note: "refused by Searchable: it only reads", error: refusedLive };
  let key: string | null;
  try { key = await connectionFor(ctx, input.platform); } catch (e) { return { ...base, note: (e as OneConnectError).code ?? "grant lookup failed", error: e }; }
  if (!key) return { ...base, note: "not in the grant", error: new NotConnected(input.platform) };
  // An empty path means "look the action up": runAction reads method, path and the
  // custom tag (connection key in the body) from the catalog and fills pathParams.
  const lookUp = input.path === "";
  const body = !lookUp && isOneServed(input.path) && input.body && typeof input.body === "object" && !Array.isArray(input.body)
    ? { connectionKey: key, ...(input.body as Record<string, unknown>) }
    : input.body;
  // Keep to the One plan's per-minute limit, shared by everything this user runs (one-budget.ts).
  let budget: Budget;
  try {
    budget = await ensurePlan(ctx.userId, async () => {
      const st = await getSettings(ctx.db, ctx.userId);
      return { plan: st.onePlan ?? "auto", rpm: st.oneRpm ?? null };
    });
    if (!budget.restored) await restoreBudget(ctx.db, ctx.userId, budget);
    await budget.acquire(ctx.priority ?? priorityFor(ctx.actor), { maxWaitMs: ctx.maxWaitMs });
  } catch (e) {
    if (e instanceof OneBudgetDeadline) {
      return { ...base, status: 429, refusal: "rate_limit", data: { error: "One asked Searchable to slow down. Try again in a moment." }, retryAfterMs: Math.max(0, e.until.getTime() - Date.now()), note: "held by Searchable: One asked it to slow down and this call could not wait", error: e };
    }
    if (e instanceof OneQuotaHeld) {
      return { ...base, status: 402, refusal: "plan_limit", data: { error: "This month's One requests are used up. Searchable checks again later." }, retryAfterMs: Math.max(0, e.until.getTime() - Date.now()), note: "held by Searchable: the One plan's monthly requests are used up" };
    }
    throw e;
  }
  try {
    const res = await withTimeout(ctx.oneConnect.runAction(ctx.userId, {
      connectionKey: key!, actionId: input.actionId,
      ...(lookUp ? { pathParams: input.pathParams } : { method: input.method, path: fillPath(input.path, input.pathParams) }),
      body, query: input.query, headers: input.headers,
    }), ctx.timeoutMs ?? ONE_TIMEOUT_MS[ctx.priority ?? priorityFor(ctx.actor)]);
    const seen = fromRateLimit(res.rateLimit);
    const retryAfterMs = seen?.retryAfterMs ?? retryAfterFrom(res.data) ?? (res.refusal === "rate_limit" ? seen?.resetMs ?? null : null);
    budget.observe({ status: res.status, limit: seen?.limit ?? null, remaining: seen?.remaining ?? null, resetMs: seen?.resetMs ?? null, retryAfterMs, refusal: res.refusal, unlimited: seen?.unlimited ?? false });
    saveBudget(ctx.db, ctx.userId, budget);
    countOneCall(ctx.db, ctx.userId, res.refusal === "rate_limit" || res.refusal === "plan_limit");
    return {
      ...base, status: res.status, ok: res.ok, data: res.data, blockedByGrant: res.blockedByGrant, refusal: res.refusal,
      retryAfterMs,
      note: res.blockedByGrant ? "outside the grant" : res.refusal === "rate_limit" ? "One asked Searchable to slow down" : res.refusal === "plan_limit" ? "One plan limit reached" : res.ok ? null : `answered ${res.status}`,
    };
  } catch (e) {
    countOneCall(ctx.db, ctx.userId, false);
    if (e instanceof OneTimeout) return { ...base, status: 0, note: e.message, error: e };
    if (e instanceof OneConnectError) return { ...base, status: e.status ?? 0, note: e.code, error: e };
    return { ...base, note: String((e as Error).message ?? e).slice(0, 300), error: e };
  }
}

async function run(ctx: CallCtx, input: CallInput<unknown, unknown>): Promise<{ res: RawCallResult; error: unknown; row: LedgerRow | null }> {
  const started = Date.now();
  const out = await send(ctx, input);
  const ms = Date.now() - started;
  const ins: LedgerInsert = {
    userId: ctx.userId, sourceId: ctx.sourceId ?? null, actor: ctx.actor, clientId: ctx.clientId ?? null,
    platform: input.platform, action: input.action, actionId: input.actionId, method: input.method, path: input.path,
    mode: ctx.mode, level: input.level, status: out.status, ok: out.ok, blockedByGrant: out.blockedByGrant,
    refusal: out.refusal, ms, summary: input.summary, note: out.note,
  };
  let row: LedgerRow | null = null;
  if (ctx.rollup) {
    ctx.rollup.add(ins);
  } else {
    row = await recordLedger(ctx.db, ins);
    try { ctx.emit?.({ type: "ledger", row }); } catch { /* listener errors never fail a call */ }
  }
  const { note: _n, error, ...rest } = out;
  return { res: { ...rest, ms, ledgerId: row?.id ?? null }, error, row };
}

export const one = {
  /** Throws on refusal, HTTP failure or a missing connection. `pick` maps the answer. */
  async call<Out, T = Out>(ctx: CallCtx, input: CallInput<Out, T>): Promise<T> {
    const { res, error, row } = await run(ctx, input as CallInput<unknown, unknown>);
    if (res.blockedByGrant) throw new BlockedByGrant(input.actionId, row);
    if (error) throw error;
    if (!res.ok) throw new HttpError(res.status, res.data);
    return input.pick ? input.pick(res.data as Out) : (res.data as T);
  },

  /** Writes the row and returns it; never throws on refusal (Access receipt). */
  async attempt(ctx: CallCtx, input: CallInput<unknown, unknown>): Promise<LedgerRow> {
    const { row, error, res } = await run({ ...ctx, rollup: undefined }, input);
    if (error instanceof OneConnectError && error.code === "reconnect_required") throw error;
    return row ?? toLedgerRow({ id: newId("led"), at: new Date(), userId: ctx.userId, sourceId: ctx.sourceId ?? null, actor: ctx.actor, clientId: ctx.clientId ?? null, platform: input.platform, action: input.action, actionId: input.actionId, method: input.method, path: input.path, mode: ctx.mode, level: input.level, status: res.status, ok: res.ok, blockedByGrant: res.blockedByGrant, refusal: res.refusal, ms: res.ms, summary: input.summary, note: null });
  },

  /** Engine use: never throws on an HTTP status. Rethrows connection-level errors. */
  async raw(ctx: CallCtx, input: CallInput<unknown, unknown>): Promise<RawCallResult> {
    const { res, error } = await run(ctx, input);
    if (error) throw error;
    return res;
  },

  grantedConnections,
  forgetGrant,
};

// ---------- the budget's memory across restarts (E-44) ----------

async function restoreBudget(db: Db, userId: string, budget: Budget): Promise<void> {
  budget.restored = true;
  try {
    const [row] = await db.select().from(oneBudgetState).where(eq(oneBudgetState.userId, userId));
    if (row) budget.restore({ learnedRpm: row.learnedRpm, learnedAt: row.learnedAt, quotaUntil: row.quotaUntil });
  } catch { /* an older database without the table: the budget learns again */ }
}

function saveBudget(db: Db, userId: string, budget: Budget): void {
  const st = budget.persisted();
  if (st.sig === budget.savedSig) return;
  budget.savedSig = st.sig;
  const values = { learnedRpm: st.learnedRpm, learnedAt: st.learnedAt, quotaUntil: st.quotaUntil, updatedAt: new Date() };
  void db.insert(oneBudgetState).values({ userId, ...values }).onConflictDoUpdate({ target: oneBudgetState.userId, set: values }).catch(() => { budget.savedSig = ""; });
}

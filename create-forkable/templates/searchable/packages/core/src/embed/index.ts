// Embedders and the embed worker: pending_embeddings -> chunk_embeddings. Each vector is stored
// once, on its chunk (E-21): the same text again (an edited item that kept a paragraph, a copy in
// a second tool) takes the vector one of the person's chunks already has, by text_hash and model.

import { maybeAnalyze } from "../db/analyze.js";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import type { SettingsData } from "../contract.js";
import type { EngineCtx } from "../ctx.js";
import { chunks, pendingEmbeddings, users } from "../db/schema.js";
import type { EmbedderStatus, SemanticOffReason } from "../api-types.js";
import { BlockedByGrant, HttpError, NotConnected } from "../errors.js";
import { grantedConnections, one, OneTimeout } from "../one.js";
import { OneBudgetDeadline } from "../one-budget.js";
import { platformName } from "../platforms.js";
import { hashEmbed, LOCAL_LABEL, LOCAL_MODEL } from "./local-hash.js";
import { DIMS, PROVIDERS, type TaskType } from "./providers.js";

export interface EmbedderSpec { id: string; label: string; semantic: boolean; local: boolean; provider: string; model: string }

export function modelId(s: SettingsData): string {
  return `${s.embedding.provider}:${s.embedding.model}@${s.embedding.dims}`;
}

export function pickEmbedder(settings: SettingsData, mode: "fixture" | "connect"): EmbedderSpec {
  if (mode === "fixture" || settings.embedding.provider === "local") return { id: LOCAL_MODEL, label: LOCAL_LABEL, semantic: false, local: true, provider: "local", model: "hash-v1" };
  return { id: modelId(settings), label: `${settings.embedding.provider} ${settings.embedding.model}`, semantic: true, local: false, provider: settings.embedding.provider, model: settings.embedding.model };
}

export function vectorLiteral(v: number[]): string {
  return `[${v.map((x) => (Number.isFinite(x) ? Number(x.toFixed(7)) : 0)).join(",")}]`;
}

async function userMode(ctx: EngineCtx, userId: string): Promise<"fixture" | "connect"> {
  const [u] = await ctx.db.select({ s: users.isSample }).from(users).where(eq(users.id, userId));
  return u?.s ? "fixture" : "connect";
}

async function embedTexts(ctx: EngineCtx, userId: string, spec: EmbedderSpec, texts: string[], task: TaskType, limits: { maxWaitMs?: number; timeoutMs?: number } = {}): Promise<number[][]> {
  if (spec.local) return texts.map(hashEmbed);
  const factory = PROVIDERS[spec.provider];
  if (!factory) throw new Error(`unknown embedding provider ${spec.provider}`);
  const p = factory(spec.model);
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += p.batch) {
    const part = texts.slice(i, i + p.batch).map((t) => t.slice(0, 24_000));
    const vecs = await one.call(
      // a search's own query embed is a call the person waits on, with a short leash (E-11)
      { db: ctx.db, userId, actor: "embedder", ...(task === "query" ? { priority: "now" as const } : {}), mode: "connect", oneConnect: ctx.oneConnect, transport: ctx.transport, ...limits },
      p.build(part, task),
    );
    if (vecs.length !== part.length) throw new Error(`embedder returned ${vecs.length} vectors for ${part.length} texts`);
    out.push(...vecs.map((v) => (v.length === DIMS ? v : v.slice(0, DIMS))));
  }
  return out;
}

// ---------- the embed worker's own backoff (E-04) ----------
// When the embedder has no access or keeps failing, the worker stops asking for a while
// (1, 5, 15 min, then every 15 min), logs once an hour instead of once a batch, and
// when a call works again the whole backlog is due at once so it drains.

const HOLD_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;
const LOG_EVERY_MS = 3_600_000;
interface Hold { until: number; failures: number; since: number; lastLog: number; lastReason: string | null }
const holds = new Map<string, Hold>();

/** When the embed worker asks again, or null when it is not holding. */
export function embedHold(userId: string): { until: Date; failures: number; since: Date } | null {
  const h = holds.get(userId);
  return h ? { until: new Date(h.until), failures: h.failures, since: new Date(h.since) } : null;
}

/** Ask again on the next pass (a new sign-in, a re-grant, the person pressing Try again). */
export function clearEmbedHold(userId: string): void {
  const h = holds.get(userId);
  if (h) h.until = 0;
}

function holdFor(ctx: EngineCtx, userId: string, reason: string, message: string, at: number, raw?: string): void {
  const h = holds.get(userId) ?? { until: 0, failures: 0, since: at, lastLog: 0, lastReason: null };
  h.failures++;
  h.until = at + HOLD_MS[Math.min(h.failures - 1, HOLD_MS.length - 1)]!;
  if (at - h.lastLog >= LOG_EVERY_MS || h.lastReason !== reason) {
    ctx.log(`search by meaning is paused: ${message}${raw ? ` (${raw})` : ""} Asking again at ${new Date(h.until).toISOString()}; this line repeats at most once an hour.`);
    h.lastLog = at;
    h.lastReason = reason;
  }
  holds.set(userId, h);
}

/** Chunks read per round: two OpenAI calls' worth. */
const EMBED_READ = 256;

/** Embeds pending chunks for a user (cache first). A no-op in keyword mode. */
export async function embedPending(ctx: EngineCtx, userId: string, limit = 512): Promise<{ embedded: number; cached: number; failed: number; held?: boolean }> {
  if (ctx.capability.mode !== "hybrid") return { embedded: 0, cached: 0, failed: 0 };
  const settings = await ctx.settingsFor(userId);
  const spec = pickEmbedder(settings, await userMode(ctx, userId));
  const hold = holds.get(userId);
  if (hold && ctx.now().getTime() < hold.until) return { embedded: 0, cached: 0, failed: 0, held: true };
  let embedded = 0, cached = 0, failed = 0;
  for (;;) {
    const rows = await ctx.db.select({ chunkId: pendingEmbeddings.chunkId, attempts: pendingEmbeddings.attempts, text: chunks.text, textHash: chunks.textHash })
      .from(pendingEmbeddings).innerJoin(chunks, eq(chunks.id, pendingEmbeddings.chunkId))
      .where(and(eq(pendingEmbeddings.userId, userId), lte(pendingEmbeddings.nextAt, ctx.now())))
      // the provider call splits these into its own batch size; a bigger read means fewer round trips (E-24)
      .limit(Math.min(EMBED_READ, limit - embedded - cached - failed));
    if (!rows.length) break;
    try {
      // the same text already read for meaning: copy that vector, no call (the cache, without a second copy)
      const reused = new Set(((await ctx.db.execute(sql`
        insert into chunk_embeddings (chunk_id, user_id, model, embedding)
        select c.id, c.user_id, ${spec.id}, v.embedding from chunks c
        cross join lateral (
          select ce.embedding from chunks c2 join chunk_embeddings ce on ce.chunk_id = c2.id
          where c2.user_id = c.user_id and c2.text_hash = c.text_hash and c2.id <> c.id and ce.model = ${spec.id} limit 1) v
        where c.user_id = ${userId} and c.id in (${sql.join(rows.map((r) => sql`${r.chunkId}`), sql`, `)})
        on conflict (chunk_id) do update set model = excluded.model, embedding = excluded.embedding
        returning chunk_id`)).rows as { chunk_id: string }[]).map((x) => x.chunk_id));
      const miss = rows.filter((r) => !reused.has(r.chunkId));
      const uniqMiss = [...new Map(miss.map((r) => [r.textHash, r])).values()];
      if (uniqMiss.length) {
        const vecs = await embedTexts(ctx, userId, spec, uniqMiss.map((r) => r.text), "document");
        const byHash = new Map(uniqMiss.map((r, i) => [r.textHash, vectorLiteral(vecs[i]!)]));
        // one statement per 64 chunks, not one per vector (E-24); chunks sharing a text share the call
        for (let i = 0; i < miss.length; i += 64) {
          const part = miss.slice(i, i + 64).map((r) => sql`(${r.chunkId}, ${userId}, ${spec.id}, ${byHash.get(r.textHash)!}::vector)`);
          await ctx.db.execute(sql`
            insert into chunk_embeddings (chunk_id, user_id, model, embedding) values ${sql.join(part, sql`, `)}
            on conflict (chunk_id) do update set model = excluded.model, embedding = excluded.embedding`);
        }
      }
      await ctx.db.delete(pendingEmbeddings).where(inArray(pendingEmbeddings.chunkId, rows.map((r) => r.chunkId)));
      embedded += uniqMiss.length;
      cached += rows.length - miss.length;
      if (uniqMiss.length) {
        noteEmbed(userId, spec, null);
        // back after a pause: everything that waited is due now, so the backlog drains
        if (holds.delete(userId)) {
          await ctx.db.update(pendingEmbeddings).set({ nextAt: ctx.now(), attempts: 0 }).where(eq(pendingEmbeddings.userId, userId));
          ctx.log("search by meaning works again; reading the waiting backlog");
        }
      }
    } catch (e) {
      failed += rows.length;
      noteEmbed(userId, spec, e);
      const f = failureOf(e, spec);
      holdFor(ctx, userId, f.reason, f.message, ctx.now().getTime(), f.raw);
      // no access is the person's to fix, not these chunks' fault: they keep their place in line
      if (f.reason !== "not_in_grant") {
        for (const r of rows) {
          await ctx.db.update(pendingEmbeddings).set({ attempts: r.attempts + 1, nextAt: new Date(ctx.now().getTime() + Math.min(60_000 * 2 ** r.attempts, 6 * 3_600_000)) }).where(eq(pendingEmbeddings.chunkId, r.chunkId));
        }
      }
      break;
    }
    if (embedded + cached + failed >= limit) break;
  }
  // the first embeddings of a big index arrive here, not in a sync run: keep the planner's statistics current (perf item 4)
  if (embedded) void maybeAnalyze(ctx.db, (l) => ctx.log(l)).catch(() => {});
  return { embedded, cached, failed };
}

const queryCache = new Map<string, { at: number; v: number[] }>();
/** A query's vector is kept this long (the same words mean the same thing), for at most QUERY_CACHE_MAX queries. */
export const QUERY_CACHE_TTL_MS = 24 * 3_600_000;
const QUERY_CACHE_MAX = 5000;
/** One in-flight embed per text, so a search that stopped waiting and the next one share the call. */
const inflight = new Map<string, Promise<number[]>>();
/** Case, spacing and a trailing question mark or full stop do not change what a query means. */
export function queryCacheKey(model: string, text: string): string {
  return `${model}\u0000${text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").replace(/[?.!\s]+$/, "").trim()}`;
}
/** A search's query embed: its turn in the One budget within 1.5 s, the call within 2.5 s, else keyword (E-11). */
export const QUERY_EMBED = { waitMs: 1_500, timeoutMs: 2_500 };

// ---------- is the semantic arm working (D41) ----------

/** The last embed outcome per user, from queries and from the embed worker. In memory: a restart asks again. */
const health = new Map<string, { ok: boolean; reason: SemanticOffReason | null; platform: string | null; message: string | null; at: number }>();

/** What went wrong, for a person (plain, E-28) and for the log (the provider's own words, `raw`). */
function failureOf(e: unknown, spec: EmbedderSpec): { reason: SemanticOffReason; message: string; raw?: string } {
  const name = platformName(spec.provider);
  if (e instanceof NotConnected || e instanceof BlockedByGrant) return { reason: "not_in_grant", message: `Connect ${name} in One to turn it on.` };
  const code = (e as { code?: string })?.code;
  if (code === "reconnect_required") return { reason: "not_in_grant", message: `Sign in with One again so Searchable can use ${name}.` };
  return { reason: "error", message: `${name} is not answering. Searchable keeps trying.`, raw: String((e as Error)?.message ?? e).slice(0, 160) };
}

function noteEmbed(userId: string, spec: EmbedderSpec, e: unknown | null): void {
  if (spec.local) return;
  if (e === null) { health.set(userId, { ok: true, reason: null, platform: spec.provider, message: null, at: Date.now() }); return; }
  const f = failureOf(e, spec);
  health.set(userId, { ok: false, reason: f.reason, platform: spec.provider, message: f.message, at: Date.now() });
}

/** What a search would get from the vector arm right now, without calling anything, with how much waits and when it asks again (E-04). */
export async function semanticStatus(ctx: EngineCtx, userId: string): Promise<EmbedderStatus> {
  const spec = pickEmbedder(await ctx.settingsFor(userId), await userMode(ctx, userId));
  await checkGrant(ctx, userId, spec);
  const st = statusFor(ctx, userId, spec);
  if (ctx.capability.mode !== "hybrid") return st;
  const [{ n } = { n: 0 }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(pendingEmbeddings).where(eq(pendingEmbeddings.userId, userId));
  const h = holds.get(userId);
  const fail = health.get(userId);
  return { ...st, pending: n, nextTryAt: h && h.until > ctx.now().getTime() ? new Date(h.until).toISOString() : null, since: !st.semantic && fail && !fail.ok ? new Date(h?.since ?? fail.at).toISOString() : null };
}

/**
 * Health only changes when a call to the embedder fails, and an idle account makes no calls:
 * removing OpenAI in One went unnoticed. Compare with the connections One lists (cached a
 * minute): gone means off now, back means ask again now. An empty or failed list says nothing.
 */
async function checkGrant(ctx: EngineCtx, userId: string, spec: EmbedderSpec): Promise<void> {
  if (spec.local || !ctx.oneConnect || ctx.capability.mode !== "hybrid") return;
  const conns = await grantedConnections(ctx.oneConnect, userId).catch(() => null);
  if (!conns?.length) return;
  const has = conns.some((c) => c.platform === spec.provider);
  const h = health.get(userId);
  if (!has && h?.reason !== "not_in_grant") noteEmbed(userId, spec, new NotConnected(spec.provider));
  else if (has && h && !h.ok && h.reason === "not_in_grant") { health.delete(userId); clearEmbedHold(userId); }
}

function statusFor(ctx: EngineCtx, userId: string, spec: EmbedderSpec): EmbedderStatus {
  if (ctx.capability.mode !== "hybrid") return { model: spec.id, semantic: false, reason: "keyword_mode", platform: null, message: "This database cannot compare meaning, so Searchable matches your words." };
  if (spec.local) return { model: spec.id, semantic: false, reason: "sample", platform: null, message: null };
  const h = health.get(userId);
  if (h && !h.ok) return { model: spec.id, semantic: false, reason: h.reason, platform: h.platform, message: h.message };
  return { model: spec.id, semantic: true, reason: null, platform: spec.provider, message: null };
}

/** Test hook: forget what the embedder did. */
export function resetSemanticHealth(): void { health.clear(); queryCache.clear(); holds.clear(); }

export interface QueryVector { vector: number[] | null; status: EmbedderStatus }

/** The query vector (query task type), cached 10 minutes by text, with what happened when it could not be made. `fresh` skips the cache read. */
export async function embedQueryWithStatus(ctx: EngineCtx, userId: string, text: string, o: { fresh?: boolean } = {}): Promise<QueryVector> {
  const settings = await ctx.settingsFor(userId);
  const spec = pickEmbedder(settings, await userMode(ctx, userId));
  if (ctx.capability.mode !== "hybrid" || !text.trim()) return { vector: null, status: statusFor(ctx, userId, spec) };
  const key = queryCacheKey(spec.id, text);
  const hit = queryCache.get(key);
  if (hit && !o.fresh && Date.now() - hit.at < QUERY_CACHE_TTL_MS) return { vector: hit.v, status: statusFor(ctx, userId, spec) };
  // the embedder has no access and the worker already knows it: do not make the person wait on a call that cannot work
  const held = holds.get(userId);
  const known = health.get(userId);
  if (held && held.until > Date.now() && known && !known.ok && known.reason === "not_in_grant") return { vector: null, status: statusFor(ctx, userId, spec) };
  try {
    let call = inflight.get(key);
    if (!call) {
      call = embedTexts(ctx, userId, spec, [text], "query", { maxWaitMs: QUERY_EMBED.waitMs, timeoutMs: QUERY_EMBED.timeoutMs }).then(([x]) => {
        if (!x) throw new Error("the embedder returned no vector");
        queryCache.set(key, { at: Date.now(), v: x });
        if (queryCache.size > QUERY_CACHE_MAX) { const k = queryCache.keys().next().value; if (k) queryCache.delete(k); }
        return x;
      }).finally(() => inflight.delete(key));
      inflight.set(key, call);
    }
    const v = await call;
    noteEmbed(userId, spec, null);
    return { vector: v, status: statusFor(ctx, userId, spec) };
  } catch (e) {
    ctx.log(`query embed failed: ${(e as Error).message}`);
    // slow, not broken: this search matches words, and the next one asks again
    if (e instanceof OneTimeout || e instanceof OneBudgetDeadline || (e instanceof HttpError && e.status === 429)) {
      return { vector: null, status: { model: spec.id, semantic: false, reason: "error", platform: spec.provider, message: `${platformName(spec.provider)} took too long to answer.` } };
    }
    noteEmbed(userId, spec, e);
    return { vector: null, status: statusFor(ctx, userId, spec) };
  }
}

/** The query vector, or null in keyword mode or when the embedder fails. */
export async function embedQuery(ctx: EngineCtx, userId: string, text: string): Promise<number[] | null> {
  return (await embedQueryWithStatus(ctx, userId, text)).vector;
}

export { LOCAL_LABEL, LOCAL_MODEL, hashEmbed };

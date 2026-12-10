// The in-process scheduler (SPEC 13): a 30 s tick starts due source runs (at most
// SEARCHABLE_SYNC_CONCURRENCY at once), and a 5 s worker loop embeds, classifies and
// matches entities for users whose index changed. Sample sources run the same
// path on the fixture transport. Everything reads deps per call, so a Connect
// reload reaches the next run.

import { judgeRelations, pendingRelations } from "@searchable/core";
import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql } from "drizzle-orm";
import { forgetSourceActivity, repairIndex, catchingUp, pruneStorage, STORAGE_KEEP, recheckRefused, auditPastMerges, consolidatePending, attachNewConnections, quotaHeld, flushOneUsage, heldSourceLeases, classifyPending, dbSchema, embedPending, runEntityMatch, runSource, sourceHealth, type RunSummary, type RunTrigger, type SourceHealth } from "@searchable/core";
import type { Deps } from "./deps.js";
import { retryRetirements } from "./account-retire.js";
import { defaultOf, dropAbandonedStages, markerLive, refreshAll } from "./default-connect.js";
import { connectModeOf } from "./config.js";

const { sources, runs, users, settings, oauthPending, oauthCodes, oauthTokens, ledger, pendingEmbeddings, connectUsers } = dbSchema;

export interface KickOptions { trigger: RunTrigger; full?: boolean; estimate?: number | null }

export interface Scheduler {
  start(): void;
  stop(): void;
  /** Starts a run now (or joins the one in flight). Resolves when it ends. */
  kick(sourceId: string, opts: KickOptions): Promise<RunSummary | null>;
  isRunning(sourceId: string): boolean;
  /** The first-run estimate while a run is in flight. */
  progress(sourceId: string): SourceHealth["progress"] | undefined;
  /** Embed, classify and match for a user now (sample bootstrap, tests). */
  runWorkers(userId: string, opts?: { match?: boolean }): Promise<void>;
  markDirty(userId: string): void;
  /** Sources the tick must leave alone (the sample bootstrap runs them itself). */
  hold(sourceIds: string[]): () => void;
  tick(): Promise<void>;
  idle(): Promise<void>;
}

const TICK_MS = 30_000;
const WORK_MS = 5_000;
const MATCH_EVERY_MS = 60_000;
/** How often the tick looks for connections that joined a grant without a sign-in (D46). */
const ATTACH_EVERY_MS = 10 * 60_000;
const HOUR = 3_600_000;

export function createScheduler(deps: Deps): Scheduler {
  const bootAt = new Date();
  const inFlight = new Map<string, Promise<RunSummary | null>>();
  const estimates = new Map<string, number | null>();
  /** Items indexed so far by the run in flight, from its live progress. */
  const done = new Map<string, number>();
  const held = new Set<string>();
  /** Kicked, but in line for a slot: shown as waiting, never as updating. */
  const queued = new Set<string>();
  const dirty = new Set<string>();
  const lastMatch = new Map<string, number>();
  const workerBusy = new Set<string>();
  let tickTimer: NodeJS.Timeout | null = null;
  let workTimer: NodeJS.Timeout | null = null;
  let lastCleanup = 0;
  let lastAttach = Date.now();
  let stopped = false;
  const log = (l: string) => deps.log(`[search] ${l}`);
  /** A background step failed. Quiet while Searchable shuts down: the pool closing under a step is not news. */
  const fail = (what: string, e: unknown) => {
    const m = (e as Error)?.message ?? String(e);
    if (stopped || /pool after calling end|Client was closed|terminating connection due to administrator command|Connection terminated/i.test(m)) return;
    log(`${what} failed: ${m}`);
  };

  // Every run, scheduled or kicked (sign-in, Sync now, a new profile), waits for one
  // of SYNC_CONCURRENCY slots, so a sign-in with many sources cannot start them all
  // at once and starve the request path of database connections.
  let active = 0;
  const waiting: Array<() => void> = [];
  async function slot(): Promise<() => void> {
    if (active >= deps.env.SYNC_CONCURRENCY) await new Promise<void>((r) => waiting.push(r));
    active++;
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      active--;
      waiting.shift()?.();
    };
  }

  async function emitHealth(userId: string, sourceId: string): Promise<void> {
    try {
      const h = await sourceHealth(deps.db, sourceId);
      const p = progressOf(sourceId);
      deps.hub.emit(userId, { type: "source", sourceId, health: p ? { ...h, status: p.waiting ? h.status : "syncing", progress: p } : h });
    } catch { /* gone */ }
  }

  function progressOf(id: string): SourceHealth["progress"] | undefined {
    if (!inFlight.has(id)) return undefined;
    return { done: done.get(id) ?? 0, estimate: estimates.get(id) ?? null, ...(queued.has(id) ? { waiting: true } : {}) };
  }

  function kick(sourceId: string, opts: KickOptions): Promise<RunSummary | null> {
    const running = inFlight.get(sourceId);
    if (running) return running;
    const p = (async () => {
      const [s] = await deps.db.select({ userId: sources.userId, itemCount: sources.itemCount, lastFullPassAt: sources.lastFullPassAt }).from(sources).where(eq(sources.id, sourceId));
      if (!s) return null;
      // A share of the whole only means something on a first read. Progress counts every item the source
      // holds, so on a later update it starts near the old total and climbs past it (the sidebar showed 122%).
      estimates.set(sourceId, s.lastFullPassAt ? null : (opts.estimate ?? (s.itemCount || null)));
      queued.add(sourceId);
      await emitHealth(s.userId, sourceId);
      const release = await slot().finally(() => queued.delete(sourceId));
      void emitHealth(s.userId, sourceId);
      try {
        const sum = await runSource(deps.ctx, sourceId, {
          trigger: opts.trigger, full: opts.full,
          onProgress: (p) => {
            done.set(sourceId, p.itemCount ?? Math.max(done.get(sourceId) ?? 0, p.upserted + p.unchanged));
            void emitHealth(s.userId, sourceId);
          },
        });
        if (sum.upserted || sum.tombstoned) { dirty.add(s.userId); forgetSourceActivity(s.userId); }
        return sum;
      } catch (e) {
        log(`run ${sourceId} failed: ${(e as Error).message}`);
        return null;
      } finally {
        release();
        inFlight.delete(sourceId);
        estimates.delete(sourceId);
        done.delete(sourceId);
        await emitHealth(s.userId, sourceId);
      }
    })();
    inFlight.set(sourceId, p);
    return p;
  }

  // after an update: one plain log line per 10% of what is left to re-read and group, and the grouping
  // backfill kept moving even when no run marks the person (upgrade path); read from the database, so a
  // restart picks up where it was
  const upgradeStep = new Map<string, number>();
  const bumped = new Set<string>();
  async function upgradeProgress(): Promise<void> {
    const users = (await deps.db.selectDistinct({ userId: sources.userId }).from(sources)).map((r) => r.userId);
    for (const u of users) {
      const c = await catchingUp(deps.ctx, u, { fresh: true });
      const was = upgradeStep.get(u);
      if (!c) {
        if (was !== undefined && was >= 0) log(`index up to date: every stored record is re-read and grouped`);
        upgradeStep.set(u, -1);
        continue;
      }
      if (c.grouping.left) dirty.add(u);
      // a source waiting for its new map re-maps from stored records (no tool calls) on its next run: bring a
      // far run (an hourly or daily source) forward once, through the same slots and lease as any run
      const bump = c.staleSourceIds.filter((id) => !bumped.has(id) && !inFlight.has(id));
      if (bump.length) {
        bump.forEach((id) => bumped.add(id));
        await deps.db.update(sources).set({ nextRunAt: new Date() }).where(and(inArray(sources.id, bump), gt(sources.nextRunAt, new Date())));
      }
      const step = Math.floor(c.percent / 10);
      if (was === undefined || was < 0 || step > was) {
        log(`bringing the index up to date: ${c.percent}%, ${c.reread.left.toLocaleString("en-US")} of ${c.reread.total.toLocaleString("en-US")} stored records left to re-read, ${c.grouping.left.toLocaleString("en-US")} of ${c.grouping.total.toLocaleString("en-US")} items left to group (search works meanwhile)`);
        upgradeStep.set(u, step);
      }
    }
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    await upgradeProgress().catch((e) => log(`checking the update's progress failed: ${(e as Error).message}`));
    const now = new Date();
    const room = deps.env.SYNC_CONCURRENCY - inFlight.size;
    if (room > 0) {
      const due = await deps.db.select({ id: sources.id, userId: sources.userId, lastSuccessAt: sources.lastSuccessAt })
        .from(sources)
        .where(and(lte(sources.nextRunAt, now), notInArray(sources.status, ["paused", "awaiting_grant"])))
        .orderBy(sources.nextRunAt)
        .limit(room + inFlight.size + held.size + 20);
      const pausedUsers = new Set((await deps.db.select({ userId: settings.userId }).from(settings).where(sql`(${settings.data}->>'paused')::boolean is true`)).map((r) => r.userId));
      let started = 0;
      for (const d of due) {
        if (started >= room) break;
        // One said this month's requests are used up: leave the user's updates until it lets a call through again
        if (inFlight.has(d.id) || held.has(d.id) || pausedUsers.has(d.userId) || quotaHeld(d.userId)) continue;
        void kick(d.id, { trigger: d.lastSuccessAt ? "schedule" : "first" });
        started++;
      }
    }
    // token mode (the default Connect app): every pair that ends within 10 minutes is refreshed now
    const dc = defaultOf(deps.oneConnect);
    if (dc) {
      const r = await refreshAll(dc).catch((e) => { fail("refreshing sign-ins", e); return null; });
      if (r?.signedOut) log(`${r.signedOut} sign-in(s) ended in One; those people sign in again`);
    }
    // audit 4 item 2: a grant One said is gone whose retirement failed earlier is retried each tick
    const left = await retryRetirements(deps.db, log).catch((e) => { fail("retrying sign-outs", e); return 0; });
    if (left) log(`${left} sign-out(s) after a lost grant still waiting; those people read as signed out`);
    if (deps.oneConnect && Date.now() - lastAttach > ATTACH_EVERY_MS) {
      lastAttach = Date.now();
      await attachAll().catch((e) => fail("looking for new connections", e));
    }
    if (Date.now() - lastCleanup > HOUR) {
      lastCleanup = Date.now();
      await cleanup().catch((e) => fail("cleanup", e));
    }
  }

  /**
   * Runs a previous process left "running" (a restart, a crash) never finish on
   * their own: close them as cancelled and put their sources back in the queue.
   * A run whose source lease another live process still holds is that process's
   * own (a second server on the same data, E-45): it is left alone.
   */
  async function recoverInterrupted(bootAt: Date): Promise<void> {
    const now = new Date();
    // only runs that began before this process did, never one a boot-time kick just started
    const open = await deps.db.select({ id: runs.id, sourceId: runs.sourceId }).from(runs)
      .where(and(eq(runs.outcome, "running"), isNull(runs.finishedAt), lt(runs.startedAt, bootAt)));
    const syncing = await deps.db.select({ id: sources.id, lastSuccessAt: sources.lastSuccessAt }).from(sources)
      .where(and(eq(sources.status, "syncing"), or(isNull(sources.lastAttemptAt), lt(sources.lastAttemptAt, bootAt))));
    const held = await heldSourceLeases(deps.db, [...new Set([...open.map((r) => r.sourceId), ...syncing.map((s) => s.id)])]);
    const dead = open.filter((r) => !held.has(r.sourceId));
    const stale = dead.length
      ? await deps.db.update(runs).set({ outcome: "cancelled", finishedAt: now })
        .where(and(inArray(runs.id, dead.map((r) => r.id)), eq(runs.outcome, "running"), isNull(runs.finishedAt)))
        .returning({ sourceId: runs.sourceId })
      : [];
    const ids = [...new Set(stale.map((r) => r.sourceId))];
    for (const src of syncing) {
      if (held.has(src.id)) continue;
      await deps.db.update(sources).set({ status: src.lastSuccessAt ? "healthy" : "new", nextRunAt: now }).where(eq(sources.id, src.id));
      if (!ids.includes(src.id)) ids.push(src.id);
    }
    if (ids.length) log(`closed ${stale.length} interrupted run(s); ${ids.length} source(s) queued again`);
    if (held.size) log(`left ${held.size} source(s) alone: another Searchable process is reading them right now`);
  }

  /** A connection added to a grant in One (a second calendar) becomes a source without a new sign-in. */
  async function attachAll(): Promise<void> {
    // abandoned sign-in stages (a crash or a closed tab between the exchange and promotion) go (audit 2 H2)
    const dropped = await dropAbandonedStages(deps.db).catch((e) => { fail("dropping abandoned sign-ins", e); return 0; });
    if (dropped) log(`${dropped} unfinished sign-in(s) dropped`);
    // audit 3 High 5: signed in on the app this server runs now (kind and client id)
    const signedIn = (await deps.db.select({ userId: connectUsers.userId, reference: connectUsers.reference, clientId: connectUsers.clientId }).from(connectUsers)).filter((r) => markerLive(r, deps.env));
    for (const { userId } of signedIn) {
      // refused sources whose connection changed in One (re-granted, reconnected) try again now (E-03)
      const again = await recheckRefused(deps.ctx, userId).catch((e) => { fail("checking refused sources", e); return [] as string[]; });
      if (again.length) log(`${again.length} source(s) try again: their access changed in One`);
      for (const id of again) void kick(id, { trigger: "schedule" });
      const made = await attachNewConnections(deps.ctx, userId);
      if (made.length) log(`${made.length} new source(s) for connections added to a grant`);
      for (const id of made) void kick(id, { trigger: "first" });
    }
  }

  async function cleanup(): Promise<void> {
    const now = new Date();
    await deps.db.delete(oauthPending).where(lt(oauthPending.expiresAt, now));
    await deps.db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, now));
    await deps.db.delete(oauthTokens).where(or(lt(oauthTokens.expiresAt, now), and(isNotNull(oauthTokens.revokedAt), lt(oauthTokens.revokedAt, new Date(now.getTime() - 7 * 24 * HOUR)))));
    await deps.db.delete(ledger).where(lt(ledger.at, new Date(now.getTime() - 90 * 24 * HOUR)));
    // old runs and items removed long ago, so the folder does not grow for ever (E-21)
    const p = await pruneStorage(deps.db, { now, vectors: deps.capability.mode === "hybrid" });
    if (p.runs || p.items) log(`tidied up: ${p.runs} old run records, ${p.items} items removed more than ${STORAGE_KEEP.deletedItemDays} days ago`);
  }

  const audited = new Set<string>();
  async function runWorkers(userId: string, opts: { match?: boolean } = {}): Promise<void> {
    if (workerBusy.has(userId)) return;
    workerBusy.add(userId);
    try {
      // a pass reads up to 2,048 pieces; every call still waits its turn in the One budget (E-24)
      const e = await embedPending(deps.ctx, userId, 2048).catch((err) => { fail("embed", err); return { embedded: 0, cached: 0, failed: 0 }; });
      const due = opts.match || Date.now() - (lastMatch.get(userId) ?? 0) >= MATCH_EVERY_MS;
      let m = { merged: 0, pending: 0 };
      if (due) {
        lastMatch.set(userId, Date.now());
        m = await runEntityMatch(deps.ctx, userId).catch((err) => { fail("entity match", err); return { merged: 0, pending: 0, rejected: 0 }; });
      }
      // a meeting story's doubtful mail ("probably" prep or a follow-up): Jev checks it here, never on a request (audit D round 3)
      if (pendingRelations(userId)) await judgeRelations(deps.ctx, userId).catch((err) => fail("relation check", err));
      // once per process and person: past automatic merges that look doubtful go to review (never separated)
      if (!audited.has(userId)) {
        audited.add(userId);
        await auditPastMerges(deps.ctx, userId).catch((err) => fail("merge audit", err));
      }
      // one thing, many records: the backfill after migration 0005 and anything a run left over, 2,000 items a pass
      let c = 0, more = false;
      for (let n = 0; n < 4; n++) {
        const r = await consolidatePending(deps.ctx, userId, { limit: 500 }).catch((err) => { fail("consolidate", err); return { keyed: 0, changed: 0, things: 0 }; });
        c += r.changed;
        more = r.keyed >= 500;
        if (!more) break;
      }
      const k = await classifyPending(deps.ctx, userId, 200).catch((err) => { fail("classify", err); return { judged: 0, failed: 0 }; });
      if (e.embedded + e.cached + k.judged + m.merged + c > 0) deps.hub.emit(userId, { type: "index", added: 0, updated: k.judged, removed: 0, sourceId: "" });
      const [{ n } = { n: 0 }] = await deps.db.select({ n: sql<number>`count(*)::int` }).from(pendingEmbeddings).where(and(eq(pendingEmbeddings.userId, userId), lte(pendingEmbeddings.nextAt, new Date())));
      if (!n && !k.judged && due && !more) dirty.delete(userId);
    } finally {
      workerBusy.delete(userId);
    }
  }

  async function work(): Promise<void> {
    if (stopped) return;
    for (const u of [...dirty]) if (!quotaHeld(u)) await runWorkers(u);
  }

  return {
    start() {
      stopped = false;
      tickTimer = setInterval(() => { void tick().catch((e) => fail("tick", e)); }, TICK_MS);
      workTimer = setInterval(() => { void work().catch((e) => fail("workers", e)); }, WORK_MS);
      tickTimer.unref();
      workTimer.unref();
      void recoverInterrupted(bootAt).catch((e) => fail("recovering interrupted runs", e));
      // once per start, in the background: the owner as one person, service senders off meetings (B16); each repair
      // is idempotent, so an index already repaired does a few reads and nothing else
      void (async () => {
        const users = (await deps.db.selectDistinct({ userId: sources.userId }).from(sources)).map((r) => r.userId);
        for (const u of users) {
          if (stopped) return;
          const r = await repairIndex(deps.ctx, u).catch((e) => { fail("index repair", e); return null; });
          if (r && (r.self.added || r.self.merged || r.services.renamed || r.services.unlinked || r.staleMatches || r.companies.cleared || r.companies.moved || r.ownerName || r.mentions)) {
            log(`index repair: ${r.self.added} owner addresses added, ${r.self.merged} records folded into the owner, ${r.services.renamed} service senders renamed, ${r.services.unlinked} service links removed, ${r.staleMatches} stale duplicate questions retired, ${r.companies.cleared + r.companies.moved} people's companies set by their address, ${r.ownerName ? "owner named by their account" : "owner name unchanged"}, ${r.mentions} Slack messages given names for mentions`);
            dirty.add(u);
          }
        }
      })().catch((e) => fail("index repair", e));
      // users with work left over from a previous process
      void deps.db.selectDistinct({ userId: pendingEmbeddings.userId }).from(pendingEmbeddings).then((r) => r.forEach((x) => dirty.add(x.userId))).catch(() => {});
      setTimeout(() => { void tick().catch(() => {}); }, 2_000).unref();
    },
    stop() {
      stopped = true;
      if (tickTimer) clearInterval(tickTimer);
      if (workTimer) clearInterval(workTimer);
      void flushOneUsage();
    },
    kick,
    isRunning: (id) => inFlight.has(id),
    progress: progressOf,
    runWorkers,
    markDirty: (u) => { dirty.add(u); },
    hold(ids) { for (const i of ids) held.add(i); return () => { for (const i of ids) held.delete(i); }; },
    tick,
    async idle() { await Promise.allSettled([...inFlight.values()]); },
  };
}

export { users, inArray };

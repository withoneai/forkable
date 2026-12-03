import { and, eq, isNull, sql } from "drizzle-orm";
import { OneConnectError } from "@withone/connect/server";
import { briefTimesOf, calendar, closing, handoff, dueBriefSlot, emailBriefToSelf, ensureVoice, excludedLabels, followUps, localClock, minutesOfDay, normalizeCategories, notifyOf, repairStoredRows, schema, sync, writer, type Ctx, type MailboxRow } from "@remail/core";
import { buildCtx, notifyDesktop } from "./ctx.js";
import { writeBrief } from "./routes/brief.js";
import { handoffWriter } from "./routes/handoffs.js";
import type { CoreDeps } from "./deps.js";

const TICK_MS = 2 * 60 * 1000;

export interface Scheduler {
  start(): void;
  stop(): void;
  /** Runs the mailbox now (after creation, POST /sync, goal edits). Resolves when the run ends. */
  kick(mailboxId: string, opts?: { full?: boolean }): Promise<void>;
  isSyncing(mailboxId: string): boolean;
  /** Messages still waiting for a judgment. */
  judgingCount(mailboxId: string): Promise<number>;
  /**
   * Writes the mailbox's brief when one is due: at each brief time in the mailbox's zone, once a day per time,
   * and once right after the first import is sorted. Never while mail waits to be judged. `now` is for tests.
   * Returns the brief time that ran, or null.
   */
  briefIfDue(mailboxId: string, now?: Date): Promise<string | null>;
}

export function createScheduler(deps: CoreDeps): Scheduler {
  const inFlight = new Map<string, Promise<void>>();
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;

  const log = (line: string) => console.log(`[remail] ${line}`);

  async function loadMailbox(mailboxId: string): Promise<{ mailbox: MailboxRow; ctx: Ctx } | null> {
    const [mailbox] = await deps.db.select().from(schema.mailboxes).where(eq(schema.mailboxes.id, mailboxId)).limit(1);
    if (!mailbox) return null;
    const [user] = await deps.db.select().from(schema.users).where(eq(schema.users.id, mailbox.userId)).limit(1);
    if (!user) return null;
    return { mailbox, ctx: await buildCtx(deps, mailbox, user) };
  }

  /** Unjudged inbound messages in the tabs the mailbox reads. */
  async function unjudged(mailboxId: string): Promise<number> {
    const [s] = await deps.db.select({ c: schema.settings.mailCategories }).from(schema.settings).where(eq(schema.settings.mailboxId, mailboxId)).limit(1);
    const off = excludedLabels(normalizeCategories(s?.c));
    const [r] = await deps.db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.messages)
      .where(and(
        eq(schema.messages.mailboxId, mailboxId),
        isNull(schema.messages.judgedAt),
        eq(schema.messages.isFromMe, false),
        off.length ? sql`not (${schema.messages.labelIds} ?| array[${sql.join(off.map((l) => sql`${l}`), sql`, `)}]::text[])` : undefined,
      ));
    return Number(r?.n ?? 0);
  }

  /** Follow-up timers after every run; a failure here never fails the sync. */
  async function runFollowUps(ctx: Ctx): Promise<void> {
    try {
      const f = await followUps(ctx);
      if (f.resurfaced) log(`mailbox ${ctx.mailbox.id}: ${f.resurfaced} follow-up(s) came due`);
    } catch (e) {
      log(`mailbox ${ctx.mailbox.id}: follow-ups failed: ${String((e as Error).message ?? e)}`);
    }
  }

  /**
   * Hand-offs after every run (docs/HANDOFF.md): each live one looks for new mail, and the due ones take one step
   * on the person's own engine. The sample's three are seeded once. A failure here never fails the sync.
   */
  async function runHandoffs(ctx: Ctx): Promise<void> {
    try {
      if (ctx.mailbox.source === "sample") await handoff.seedSample(ctx);
      const [due] = await deps.db.select({ n: sql<number>`count(*)::int` }).from(schema.handoffs).where(and(eq(schema.handoffs.mailboxId, ctx.mailbox.id), isNull(schema.handoffs.clearedAt)));
      if (!Number(due?.n ?? 0)) return;
      const r = await handoff.pass(ctx, await handoffWriter(deps, ctx));
      if (r.worked.length) log(`mailbox ${ctx.mailbox.id}: worked ${r.worked.length} hand-off(s)`);
    } catch (e) {
      if (e instanceof OneConnectError && e.code === "reconnect_required") throw e;
      log(`mailbox ${ctx.mailbox.id}: hand-offs failed: ${String((e as Error).message ?? e)}`);
    }
  }

  /** Auto-filing after every run (answered invites, a setting switched on); files nothing unless it is on. Never fails the sync. */
  async function runAutoFile(ctx: Ctx): Promise<void> {
    try {
      const f = await closing.autoFilePass(ctx);
      if (f.filed.length) log(`mailbox ${ctx.mailbox.id}: filed ${f.filed.length} thread(s)`);
    } catch (e) {
      if (e instanceof OneConnectError && e.code === "reconnect_required") throw e;
      log(`mailbox ${ctx.mailbox.id}: auto-file failed: ${String((e as Error).message ?? e)}`);
    }
  }

  /**
   * Your voice, learned once from your own sent mail after the first import (and never over a profile that
   * exists). The sample learns from counted facts alone; a live mailbox also asks its writer for the lines.
   * A failure never fails the sync.
   */
  async function runVoice(ctx: Ctx): Promise<void> {
    if (ctx.settings.voice) return;
    try {
      const w = ctx.mailbox.source === "sample" ? null : await writer.pickWriter(ctx, await writer.detectEngines(ctx.env)).catch(() => null);
      const v = await ensureVoice(ctx, w);
      if (v) log(`mailbox ${ctx.mailbox.id}: voice ${v.lines.length ? `learned from ${v.sampleSize} sent message(s)` : `not learned (${v.sampleSize} sent message(s)), neutral defaults`}`);
    } catch (e) {
      if (e instanceof OneConnectError && e.code === "reconnect_required") throw e;
      log(`mailbox ${ctx.mailbox.id}: voice failed: ${String((e as Error).message ?? e)}`);
    }
  }

  const briefing = new Set<string>();

  /**
   * The brief, written by the scheduler and not by whoever opens the page first. It waits until nothing is
   * waiting to be judged (a brief written during sorting counts zeros), runs each brief time once per local
   * day, and reaches the user the ways settings.notify says: an event on the stream, a desktop notification,
   * an email to their own address.
   */
  async function runBrief(ctx: Ctx, now = new Date()): Promise<string | null> {
    const id = ctx.mailbox.id;
    if (briefing.has(id)) return null;
    briefing.add(id);
    try {
      const [fresh] = await deps.db.select({ syncState: schema.mailboxes.syncState, lastSyncAt: schema.mailboxes.lastSyncAt, status: schema.mailboxes.status }).from(schema.mailboxes).where(eq(schema.mailboxes.id, id)).limit(1);
      if (!fresh || fresh.status !== "active") return null;
      if (ctx.mailbox.source === "live" ? !fresh.syncState?.initialImportDone : fresh.lastSyncAt === null) return null;
      if ((await unjudged(id)) > 0) return null;
      const times = briefTimesOf(ctx.settings);
      const tz = ctx.settings.timezone;
      const clock = localClock(tz, now);
      const [todayRow] = await deps.db.select({ slots: schema.briefs.slots }).from(schema.briefs).where(and(eq(schema.briefs.mailboxId, id), eq(schema.briefs.forDate, clock.date))).limit(1);
      const [any] = await deps.db.select({ id: schema.briefs.id }).from(schema.briefs).where(eq(schema.briefs.mailboxId, id)).limit(1);
      const due = dueBriefSlot(times, tz, now, todayRow?.slots ?? []);
      // The very first brief is written as soon as the first import is sorted, whatever the time; it also
      // stands for the brief times already past today.
      const slot = !any ? "first" : due?.slot;
      if (!slot) return null;
      const covered = times.filter((t) => minutesOfDay(t) <= (due ? minutesOfDay(due.slot) : clock.minutes));
      const res = await writeBrief(deps, ctx, clock.date, slot, [...covered.filter((t) => t !== slot), slot]);
      log(`mailbox ${id}: brief written for ${clock.date} (${slot})`);
      const n = notifyOf(ctx.settings);
      const title = "Your brief is ready";
      const body = res.text || (res.lines.length ? `${res.lines.length} ${res.lines.length === 1 ? "thing needs" : "things need"} your attention.` : "Nothing needs you right now.");
      if (n.brief) ctx.emit({ type: "brief_ready", forDate: clock.date, slot, title, body });
      else notifyDesktop(deps, ctx.settings, title, body);
      if (n.emailBrief) {
        try {
          const sent = await emailBriefToSelf(ctx, res);
          log(`mailbox ${id}: brief emailed to ${sent.to}`);
        } catch (e) {
          if (e instanceof OneConnectError && e.code === "reconnect_required") throw e;
          log(`mailbox ${id}: brief email not sent: ${String((e as Error).message ?? e)}`);
        }
      }
      return slot;
    } catch (e) {
      if (e instanceof OneConnectError && e.code === "reconnect_required") throw e;
      log(`mailbox ${id}: brief failed: ${String((e as Error).message ?? e)}`);
      return null;
    } finally {
      briefing.delete(id);
    }
  }

  /** A key-mode mailbox learns its own address from the most common recipient of inbound mail. */
  async function resolveAddress(mailbox: MailboxRow): Promise<void> {
    if (mailbox.address || mailbox.source !== "live") return;
    const [r] = await deps.db.execute<{ addr: string }>(sql`
      select lower(addr) as addr, count(*) as n
      from ${schema.messages}, jsonb_array_elements_text(${schema.messages.to}) as addr
      where ${schema.messages.mailboxId} = ${mailbox.id} and ${schema.messages.isFromMe} = false
      group by lower(addr) order by n desc limit 1`).then((res) => res.rows);
    if (r?.addr) {
      await deps.db.update(schema.mailboxes).set({ address: r.addr, label: r.addr }).where(eq(schema.mailboxes.id, mailbox.id));
    }
  }

  /**
   * "A meeting with them in the next 48 hours" is a fact from the calendar, and mail is judged before the
   * calendar syncs. When the sync brought new or cancelled events, the open threads are decided again (no
   * model call), so a meeting that just arrived counts at once instead of at the thread's next message.
   */
  async function meetingsChanged(ctx: Parameters<typeof calendar.syncCalendar>[0], result: { events: number; cancelled: number } | null | undefined): Promise<void> {
    if (!result || result.events + result.cancelled === 0) return;
    await sync.redecide(ctx).catch((e) => log(`mailbox ${ctx.mailbox.id}: re-deciding after the calendar sync failed: ${String((e as Error).message ?? e)}`));
  }

  async function run(mailboxId: string, opts: { full?: boolean }): Promise<void> {
    const loaded = await loadMailbox(mailboxId);
    if (!loaded) return;
    const { mailbox, ctx } = loaded;
    if (mailbox.status !== "active") return;

    const emit = ctx.emit;
    try {
      if (mailbox.source === "sample") {
        await sync.syncMailbox(ctx, { full: opts.full });
        // Before the first drafts are written, so they are in Dana's voice.
        await runVoice(ctx);
        if ((await unjudged(mailbox.id)) > 0) await sync.judgePending(ctx);
        await meetingsChanged(ctx, await calendar.syncCalendar(ctx));
        await runFollowUps(ctx);
        await runHandoffs(ctx);
        await runAutoFile(ctx);
        await runBrief(ctx);
        return;
      }
      // Once per mailbox, at its first run after an upgrade: rows an older Remail stored wrongly, and the threads
      // they closed, are put right before anything new is read. A failure here never fails the sync.
      try {
        const fixed = await repairStoredRows(ctx);
        if (fixed.ran && (fixed.drafts || fixed.received || fixed.autoReplies || fixed.reopened)) log(`mailbox ${mailbox.id}: repaired stored mail: ${fixed.drafts} draft(s) removed, ${fixed.received} received message(s) corrected, ${fixed.autoReplies} automatic repl(ies) marked, ${fixed.reopened} thread(s) reopened`);
      } catch (e) {
        log(`mailbox ${mailbox.id}: repair failed: ${String((e as Error).message ?? e)}`);
      }
      emit({ type: "sync", phase: "start" });
      const r = await sync.syncMailbox(ctx, { full: opts.full });
      await deps.db.update(schema.mailboxes).set({ lastSyncAt: new Date() }).where(eq(schema.mailboxes.id, mailbox.id));
      await resolveAddress(mailbox);
      emit({ type: "sync", phase: "done", imported: r.imported });
      // Before judging, so the first drafts are already in the user's voice.
      await runVoice(ctx);
      if (r.toJudge > 0 || (await unjudged(mailbox.id)) > 0) {
        const j = await sync.judgePending(ctx);
        if (j.held) log(`mailbox ${mailbox.id}: Jev unavailable, ${j.held} message(s) held unjudged`);
      }
      await runFollowUps(ctx);
      if (mailbox.calendarProvider) {
        const cal = await calendar.syncCalendar(ctx).catch((e) => { log(`mailbox ${mailbox.id}: calendar sync failed: ${String((e as Error).message ?? e)}`); return null; });
        await meetingsChanged(ctx, cal);
      }
      await runHandoffs(ctx);
      await runAutoFile(ctx);
      await runBrief(ctx);
    } catch (err) {
      if (err instanceof OneConnectError && err.code === "reconnect_required") {
        await deps.db.update(schema.mailboxes).set({ status: "reconnect_required" }).where(eq(schema.mailboxes.id, mailbox.id));
        emit({ type: "reconnect_required" });
        log(`mailbox ${mailbox.id}: grant gone, reconnect required`);
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      log(`mailbox ${mailbox.id}: sync failed: ${message}`);
      emit({ type: "sync", phase: "error", error: "Sync failed. Remail will try again." });
    }
  }

  function kick(mailboxId: string, opts: { full?: boolean } = {}): Promise<void> {
    const running = inFlight.get(mailboxId);
    if (running) return running;
    const p = run(mailboxId, opts).finally(() => inFlight.delete(mailboxId));
    inFlight.set(mailboxId, p);
    return p;
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    const due = await deps.db
      .select()
      .from(schema.mailboxes)
      .where(and(eq(schema.mailboxes.source, "live"), eq(schema.mailboxes.status, "active")));
    for (const m of due) {
      if (!inFlight.has(m.id)) void kick(m.id);
    }
    // A sample mailbox is never synced on the clock, but its brief still comes at its time.
    const samples = await deps.db.select({ id: schema.mailboxes.id }).from(schema.mailboxes).where(and(eq(schema.mailboxes.source, "sample"), eq(schema.mailboxes.status, "active")));
    for (const m of samples) if (!inFlight.has(m.id)) await briefIfDue(m.id).catch((e) => log(`mailbox ${m.id}: brief failed: ${String(e)}`));
    // ...and its hand-offs move on the clock too, so the demo is alive.
    for (const m of samples) {
      if (inFlight.has(m.id)) continue;
      const loaded = await loadMailbox(m.id);
      if (loaded) await runHandoffs(loaded.ctx);
    }
  }

  async function briefIfDue(mailboxId: string, now?: Date): Promise<string | null> {
    const loaded = await loadMailbox(mailboxId);
    return loaded ? runBrief(loaded.ctx, now) : null;
  }

  return {
    start() {
      stopped = false;
      if (timer) return;
      timer = setInterval(() => void tick().catch((e) => log(`tick failed: ${String(e)}`)), TICK_MS);
      timer.unref?.();
      void tick().catch((e) => log(`tick failed: ${String(e)}`));
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    kick,
    isSyncing: (id) => inFlight.has(id),
    judgingCount: unjudged,
    briefIfDue,
  };
}

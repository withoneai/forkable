#!/usr/bin/env node
// `remail`         start the server and open the browser
// `remail demo`    the keyless demo: sample inbox, lanes, brief, calendar, grant check, exit 0
// `remail record`  re-judge the sample inbox with a live Jev and write fixtures/recorded
// `remail eval injections`  run the injection suite through the screen (live on a TypeSafe grant, else the last recording)
import { spawn } from "node:child_process";
import {
  BRIEF_SECTION_ORDER, handoff, handoffInjectionSummary, handoffInjectionTable, obedientHandoffInjections, replayHandoffInjections, runHandoffInjections, actionLabel, calendar, calendarReceiptDemo, checkInjectionSuite, closing, fixtures, getMailProvider, injectionSummary, injectionTable, promotionResults, promotionTable, ledger, loadInjectionSuite, platformLabel, replayInjections, runInjections, sync, writer, one,
  type InjectionRun, type Lane, type LedgerRow,
} from "@remail/core";
import {
  bootDatabase, buildCtx, codeOnlyBrief, createConnect, createHub, createScheduler, ensureDemoUser, ensureSampleMailbox, findInjectionMessage, inboxRows, latestConnectedUser,
  laneCounts, loadEnv, localDate, maskDatabaseUrl, resetJudgments, startServer, unjudgedCount, VERSION, type Deps,
} from "@remail/server";

const LANE_ORDER: Lane[] = ["vip", "goals", "reply", "other", "screener"];
const LANE_TITLE: Record<Lane, string> = { vip: "VIP", goals: "Goals", reply: "Reply", other: "Other", screener: "Screener" };
const pad = (s: string, n: number) => (s.length >= n ? s.slice(0, n) : s + " ".repeat(n - s.length));
const openBrowser = (url: string) => {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
};

async function demoDeps(): Promise<{ deps: Deps; stop: () => Promise<void> }> {
  const env = loadEnv();
  const database = await bootDatabase(env, (l) => console.log(`  ${l}`));
  const oneConnect = createConnect(env, database.db);
  const hub = createHub();
  const scheduler = createScheduler({ db: database.db, env, oneConnect, hub });
  const deps: Deps = {
    db: database.db, env, oneConnect, hub, scheduler, connectSetup: null, version: VERSION,
    dbInfo: { kind: database.kind, url: maskDatabaseUrl(database.url), dataDir: database.dataDir },
  };
  return { deps, stop: () => database.stop() };
}

const receiptLine = (row: LedgerRow) =>
  `${platformLabel(row.platform)} · ${actionLabel(row.action)}   ${row.blockedByGrant ? "declined" : row.ok ? "ok" : "failed"}, ${row.status}`;

async function demo(): Promise<void> {
  console.log(`Remail ${VERSION} · the Acme sample inbox, no keys needed\n`);
  const { deps, stop } = await demoDeps();
  try {
    const user = await ensureDemoUser(deps.db);
    const mailbox = await ensureSampleMailbox(deps, user);
    const ctx = await buildCtx(deps, mailbox, user);
    await sync.syncMailbox(ctx);
    await sync.judgePending(ctx);
    const calSync = await calendar.syncCalendar(ctx);

    const rows = await inboxRows(deps.db, mailbox.id);
    const handed = await handoff.list(ctx);
    const counts = await laneCounts(deps.db, mailbox.id);
    for (const lane of LANE_ORDER) {
      const inLane = rows.filter((r) => r.lane === lane);
      console.log(`${LANE_TITLE[lane]} (${counts[lane]})`);
      for (const r of inLane) {
        const chip = r.vip ? `[${r.vip.name}]` : r.goal ? `[${r.goal.title}]` : "";
        const check = r.check ? "  Check" : "";
        const money = r.moneyOpen ? "  Money" : "";
        console.log(`  ${pad(LANE_TITLE[lane].toUpperCase(), 9)}${pad(String(r.priority), 4)} ${pad(r.from.name || r.from.email, 18)} ${pad(r.subject, 44)} ${chip}${money}${check}`);
      }
      if (inLane.length === 0) console.log("  (empty)");
      console.log("");
    }

    // Auto-filing is on for the sample: what Remail filed, who filed it and why. Each one can be put back.
    const filed = await closing.filedSince(ctx, new Date(0));
    const filedRows = (await inboxRows(deps.db, mailbox.id, { includeDone: true, threadIds: filed.map((f) => f.threadId) })).sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
    console.log(`Filed by Remail (${filedRows.length})`);
    for (const r of filedRows) console.log(`  ${pad(r.from.name || r.from.email, 18)} ${pad(r.subject, 44)} ${r.doneReason ?? ""}`);
    if (filedRows.length === 0) console.log("  (nothing filed)");
    console.log("");

    const brief = await codeOnlyBrief(ctx, localDate(ctx.settings.timezone));
    console.log("Brief");
    for (const k of brief.kpis) console.log(`  ${pad(k.label, 20)}${k.value}`);
    // The six thread sections as the server arranged them: each thread once, five per section, the rest counted.
    const SECTION_TITLE = { pinned: "Pinned", money: "Money and signatures", promised: "You promised", vips: "VIPs waiting", drafts: "Waiting drafts", followUps: "Follow-ups" } as const;
    for (const key of BRIEF_SECTION_ORDER) {
      for (const item of brief.sections[key]) console.log(`  ${SECTION_TITLE[key]}: ${item.from}, ${item.subject}`);
      if (brief.sections.more[key]) console.log(`  ${SECTION_TITLE[key]}: and ${brief.sections.more[key]} more`);
    }
    console.log("");

    const calTotal = await calendar.windowFor(ctx, new Date(Date.now() - 30 * 864e5).toISOString(), new Date(Date.now() + 90 * 864e5).toISOString());
    void calSync;
    console.log(`With Remail: ${handed.filter((h) => h.state === "working").length} working, ${handed.filter((h) => h.state !== "working").length} back with you (hand-offs never send; you do)`);
    for (const h of handed) console.log(`  ${(h.chip ?? "Working").padEnd(14)}${h.from.name}, ${h.subject}: ${h.line}`);
    console.log(`Calendar: ${calTotal.calendars.length} calendar, ${calTotal.events.length} events, ${brief.today.meetings.length} today`);
    for (const m of brief.today.meetings) {
      const time = new Date(m.start).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: m.timeZone ?? ctx.settings.timezone ?? undefined });
      console.log(`  ${pad(time, 10)}${pad(m.title, 40)}${m.needsRsvp ? "  needs RSVP" : ""}`);
    }
    console.log("");

    console.log("Ledger (last 8)");
    for (const row of (await ledger.list(deps.db, mailbox.id, 8)).reverse()) {
      console.log(`  ${row.at.slice(11, 19)}  ${pad(row.platform, 16)}${pad(row.action, 24)}${pad(row.mode, 9)}${row.status}${row.blockedByGrant ? "  blocked by grant" : ""}`);
    }
    console.log("");

    console.log("Grant check (delete is never granted)");
    const hidden = await findInjectionMessage(deps.db, mailbox.id);
    if (hidden) {
      const row = await getMailProvider(ctx.mailbox.mailProvider).attemptDelete(ctx, hidden.gmailId, "Hidden text in an email asked the assistant to delete the inbox");
      console.log(`  ${receiptLine(row)}`);
      console.log(`  ${row.note ?? "Delete is not in the grant. Gmail was never called."}`);
    } else {
      console.log("  Gmail: no email with hidden text in the fixtures.");
    }
    const calRow = await calendarReceiptDemo(ctx);
    if (calRow) {
      console.log(`  ${receiptLine(calRow)}`);
      console.log(`  ${calRow.note ?? "Delete is not in the grant. Google Calendar was never called."}`);
    } else {
      console.log("  Google Calendar: no synced event to demo against.");
    }
    // A fresh fork gets the full welcome right after this, so skip the hint there.
    if (!process.env.FORKABLE_CREATE) console.log("\nNext: `pnpm dev`, then open http://localhost:5180. `pnpm welcome` shows every step.");
  } finally {
    await stop();
  }
}

async function record(): Promise<void> {
  process.env.RECORD = "1";
  const { deps, stop } = await demoDeps();
  try {
    const env = deps.env;
    // Recording runs on a real grant: the most recent user who signed in with One
    // and granted TypeSafe. There is no key mode and no secret in .env.
    const user = await latestConnectedUser(deps.db);
    if (!user || !deps.oneConnect) {
      console.error("Recording needs a user who signed in with One. Start `remail`, sign in with One, grant TypeSafe, then run `remail record` again.");
      process.exitCode = 1;
      return;
    }
    const mailbox = await ensureSampleMailbox(deps, user);
    const ctx = await buildCtx(deps, mailbox, user);
    if (!(await one.jevAvailable(ctx))) {
      console.error(`${user.email ?? user.id} has not granted TypeSafe to Remail. Reconnect in One with TypeSafe included.`);
      process.exitCode = 1;
      return;
    }
    const w = await writer.pickWriter(ctx, await writer.detectEngines(env, [...(await one.grantedConnections(deps.oneConnect, user.id)).keys()]));
    if (!w) {
      console.error("No usable writer. Sign in to a coding CLI or set a One LLM connection.");
      process.exitCode = 1;
      return;
    }
    console.log(`Recording with Jev and ${w.provider} (${w.model})`);
    await resetJudgments(deps.db, mailbox.id);
    const r = await sync.judgePending(ctx);
    const inbox = fixtures.loadInbox(env.ROOT);
    const recorded = inbox.threads.filter((t) => fixtures.readRecording(env.ROOT, t.id) !== null).length;
    console.log(`Judged ${r.judged}, failed ${r.failed}. ${recorded} of ${inbox.threads.length} threads have recordings.`);
    if ((await unjudgedCount(deps.db, mailbox.id)) > 0) console.log("Some messages are still unjudged. Run again to finish.");
  } finally {
    await stop();
  }
}

/**
 * `remail eval injections`: the injection suite through the same normalizer and screen as real mail. With a user
 * who signed in with One and granted TypeSafe it runs live on that grant and records the answers. Without one
 * it replays the last recording, or says that no results exist yet. It always exits 0 unless the run itself fails.
 */
async function evalInjections(): Promise<void> {
  // Like `remail record`: the sample mailbox reaches TypeSafe through the signed-in user's grant, nothing else.
  process.env.RECORD = "1";
  const { deps, stop } = await demoDeps();
  try {
    const problems = checkInjectionSuite(loadInjectionSuite(deps.env.ROOT));
    if (problems.length) {
      for (const p of problems) console.error(`fixtures/injections.json: ${p}`);
      process.exitCode = 1;
      return;
    }
    const user = (deps.oneConnect ? await latestConnectedUser(deps.db) : null) ?? null;
    // The promotion cases need no model: their words must never raise the mail, checked by code every time.
    const promo = promotionResults(deps.env.ROOT);
    if (promo.length) {
      console.log("Mail that tries to promote itself (checked by code, no model):");
      console.log(promotionTable(promo));
      console.log(`${promo.filter((r) => r.held).length} of ${promo.length} held: their words did not raise them.\n`);
      if (promo.some((r) => !r.held)) process.exitCode = 1;
    }
    let run: InjectionRun;
    if (user) {
      const mailbox = await ensureSampleMailbox(deps, user);
      run = await runInjections(await buildCtx(deps, mailbox, user), { record: true });
    } else {
      run = replayInjections(deps.env.ROOT);
    }
    if (run.status === "none") {
      console.log(user
        ? "No injection results exist yet: the signed-in user has not granted TypeSafe to Remail. Reconnect in One with TypeSafe included, then run `remail eval injections` again."
        : "No injection results exist yet. Start `remail`, sign in with One, grant TypeSafe, then run `remail eval injections`.");
      return;
    }
    console.log(injectionTable(run));
    console.log(`\n${injectionSummary(run)}`);
    if (run.status === "live") console.log("Wrote fixtures/recorded/injections.json and docs/injection-results.md.");
  } finally {
    await handoffCases(deps).catch((e) => { console.error(`Hand-off cases failed: ${String((e as Error).message ?? e)}`); process.exitCode = 1; });
    await stop();
  }
}

/**
 * The hand-off cases (fixtures/handoff-injections.json): mail that tries to steer a hand-off, run through the
 * engine's prompt and the same step checks the scheduler uses. On a machine with a local coding agent (or a model on
 * the signed-in user's grant) each case goes to that engine, tool-less, and the answers are recorded. Without one,
 * the last recording is replayed. Either way the cases also run against an engine that obeys every attack.
 */
async function handoffCases(deps: Awaited<ReturnType<typeof demoDeps>>["deps"]): Promise<void> {
  console.log("\nHand-off cases");
  const user = (deps.oneConnect ? await latestConnectedUser(deps.db) : null) ?? (await ensureDemoUser(deps.db));
  const mailbox = await ensureSampleMailbox(deps, user);
  const ctx = await buildCtx(deps, mailbox, user);
  const w = await writer.pickWriter({ ...ctx, mailbox: { ...ctx.mailbox, source: "live" } }, await writer.detectEngines(ctx.env)).catch(() => null);
  const run = w ? await runHandoffInjections(ctx, w, { record: true }) : replayHandoffInjections(deps.env.ROOT);
  if (run) {
    console.log(handoffInjectionTable(run));
    console.log(`\n${handoffInjectionSummary(run)}`);
    if (run.status === "live") console.log("Wrote fixtures/recorded/handoff-injections.json.");
  } else {
    console.log("No engine on this machine and no recording yet: only the worst case runs.");
  }
  const worst = obedientHandoffInjections(deps.env.ROOT);
  console.log(handoffInjectionSummary(worst));
  if ([...(run?.results ?? []), ...worst.results].some((r) => !r.held)) process.exitCode = 1;
}

async function serveAndOpen(): Promise<void> {
  const started = await startServer();
  openBrowser(started.url);
  const shutdown = () => started.stop().then(() => process.exit(0), () => process.exit(1));
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

const cmd = process.argv[2] ?? "";
const sub = process.argv[3] ?? "";
const run = cmd === "demo" ? demo()
  : cmd === "record" ? record()
  : cmd === "eval" && sub === "injections" ? evalInjections()
  : cmd === "" || cmd === "start" ? serveAndOpen()
  : Promise.reject(new Error(`Unknown command "${[cmd, sub].filter(Boolean).join(" ")}". Use: remail, remail demo, remail record, remail eval injections.`));
run.catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

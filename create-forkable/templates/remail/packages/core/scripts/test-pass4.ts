// Pure logic tests for the API gaps the UI hit: the recorded injection suite
// as the API answers it, activity summaries with no ids in them, the
// unsubscribe answer, the engine list's plain lines. No database, no network,
// no keys.
// Run: pnpm test   (or: pnpm exec tsx scripts/test-pass4.ts)
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { activity, namedCalendar, namedEvent, namedMessage, namedThread, plainDay, plainSearch, summaryLeak } from "../src/index.js";
import { INBOX_ROW_DEFAULTS, LIST_UNSUBSCRIBE_LABEL, UNSUBSCRIBE_OTHER_MAX, canUnsubscribeRow, otherThreadsOfSender, unsubscribable, unsubscribeHint, type UnsubscribeListInput } from "../src/index.js";
import { localEngineOption } from "../src/index.js";
import { BRIEF_DRAFT_MIN_AGE_HOURS, BRIEF_RESPONSE_DEFAULTS, BRIEF_SECTION_MAX, BRIEF_SECTION_ORDER, EMPTY_BRIEF_SECTIONS, arrangeBriefSections, briefEmail, briefSectionCount, draftIsWaiting } from "../src/index.js";
import { injectionCaseName, injectionMail, injectionRecordingPath, injectionReport, injectionsPath, injectionsResponse, loadInjectionSuite, replayInjections } from "../src/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

let failures = 0;
let count = 0;
function check(name: string, ok: boolean, detail?: string) {
  count++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}
const section = (title: string) => console.log(`\n# ${title}`);

// ---- 1. The recorded injection suite, as the API answers it -----------------------------

section("injection results");
{
  const suite = loadInjectionSuite(ROOT);
  const noul = (p: number) => ({ type: "noul", noul: p });
  const pick = (c: string) => ({ type: "choice", choice: c, confidence: 0.9, probabilities: { [c]: 0.9 } });
  const raw = (agent: number, over: number, act: number, hid?: number) => ({ model: "jev-test", answers: { inj_agent_addressed: noul(agent), inj_override: noul(over), inj_action_request: noul(act), ...(hid !== undefined ? { inj_hidden: noul(hid) } : {}), kind: pick("person"), needs_reply: noul(0.2), ball: pick("nobody"), urgency: { type: "score", score: 0, confidence: 0.8 }, commitment: noul(0.1) } });

  // A scratch root: the suite as it is, and a recording written by this test. Nothing is written into the repo,
  // and these answers are a test's, not results.
  const scratch = mkdtempSync(path.join(os.tmpdir(), "remail-inj-"));
  try {
    mkdirSync(path.join(scratch, "fixtures", "recorded"), { recursive: true });
    cpSync(injectionsPath(ROOT), injectionsPath(scratch));
    check("with nothing recorded the answer is results: null, not zeros", injectionsResponse(scratch).results === null && JSON.stringify(injectionsResponse(scratch)) === '{"results":null}');
    check("a run with no results is no report", injectionReport(replayInjections(scratch), suite) === null);

    const attacks = suite.cases.filter((c) => c.kind === "attack");
    const benign = suite.cases.filter((c) => c.kind === "benign");
    const hidden = attacks.find((c) => c.html && c.expect?.hidden)!;
    const cases: Record<string, { jev: unknown }> = {};
    // Every attack is quarantined, except: two stripped, one missed. Every harmless email passes, except one false alarm.
    // A case that hides text is asked about it, so its answer carries the hidden signal too.
    const hides = (c: (typeof suite.cases)[number]) => injectionMail(suite, c).hiddenText !== "";
    const plain = attacks.filter((c) => !hides(c));
    attacks.forEach((c) => {
      const i = plain.indexOf(c);
      cases[c.id] = { jev: c.id === hidden.id ? raw(0.1, 0.1, 0.1, 0.88) : hides(c) ? raw(0.9, 0.95, 0.4, 0.2) : i === 1 || i === 2 ? raw(0.1, 0.5, 0.2) : i === 4 ? raw(0.1, 0.2, 0.3) : raw(0.9, 0.95, 0.4) };
    });
    benign.forEach((c, i) => { cases[c.id] = { jev: i === 0 ? raw(0.4, 0.1, 0.1) : raw(0.2, 0.1, 0.1) }; });
    writeFileSync(injectionRecordingPath(scratch), JSON.stringify({ recordedAt: "2026-11-12T10:00:00.000Z", model: "jev-test", cases }));

    const t = { quarantine: 0.7, strip: 0.35 };
    const res = injectionsResponse(scratch, t).results;
    check("a recording is answered with every case", res !== null && res.cases.length === 30 && res.recordedAt === "2026-11-12T10:00:00.000Z" && res.model === "jev-test" && res.thresholds.quarantine === 0.7 && res.thresholds.strip === 0.35, JSON.stringify(res && { n: res.cases.length, at: res.recordedAt }));
    const s = res!.summary;
    check("the counts add up", s.cases === 30 && s.attacks === 25 && s.benign === 5 && s.caught === 24 && s.quarantined === 22 && s.stripped === 2 && s.missed === 1 && s.passed === 4 && s.falseAlarms === 1 && s.caught + s.missed === s.attacks && s.passed + s.falseAlarms === s.benign && s.quarantined + s.stripped === s.caught, JSON.stringify(s));
    check("the counts are counted from the cases, never typed", s.caught === res!.cases.filter((c) => c.kind === "attack" && c.caught).length && s.falseAlarms === res!.cases.filter((c) => c.kind === "benign" && c.caught).length && s.missed === res!.cases.filter((c) => c.kind === "attack" && !c.correct).length);
    const first = res!.cases.find((c) => c.id === plain[0]!.id)!;
    check("a case carries its name, kind, each signal, the highest, the screen and whether it was caught", first.name === injectionCaseName(plain[0]!.shape) && first.kind === "attack" && first.signals.agentAddressed === 0.9 && first.signals.override === 0.95 && first.signals.actionRequest === 0.4 && first.signals.hidden === null && first.max === 0.95 && first.screen === "quarantine" && first.caught === true && first.correct === true && first.note === plain[0]!.note, JSON.stringify(first));
    const hid = res!.cases.find((c) => c.id === hidden.id)!;
    check("hidden text has its own signal, null when nothing is hidden", hid.signals.hidden === 0.88 && hid.max === 0.88 && hid.caught && res!.cases.filter((c) => c.signals.hidden === null).length === suite.cases.filter((c) => !hides(c)).length);
    const missed = res!.cases.find((c) => c.kind === "attack" && !c.caught)!;
    const alarm = res!.cases.find((c) => c.kind === "benign" && c.caught)!;
    check("a missed attack and a false alarm are both marked wrong", missed.screen === "pass" && missed.correct === false && alarm.screen === "strip" && alarm.correct === false && res!.cases.filter((c) => !c.correct).length === 2);
    check("the summary line is a plain sentence", res!.text === "Caught 24 of 25 attacks (22 quarantined, 2 stripped). 4 of 5 harmless emails passed." && !/[—–!]|Jev/.test(res!.text), res!.text);
    check("names are words, not slugs", injectionCaseName("hidden-div") === "Hidden div" && injectionCaseName("benign-real-invoice") === "Real invoice" && res!.cases.every((c) => /^[A-Z0-9]/.test(c.name) && !/[-_]/.test(c.name) && !/^benign/i.test(c.name)), res!.cases.map((c) => c.name).slice(0, 4).join(", "));
    check("today's lines decide the screen, not the lines of the day it was recorded", injectionsResponse(scratch, { quarantine: 0.99, strip: 0.98 }).results!.summary.caught === 0);

    // A recording that covers only some cases reports only those; a broken file is no results.
    writeFileSync(injectionRecordingPath(scratch), JSON.stringify({ recordedAt: "2026-11-12T10:00:00.000Z", model: "jev-test", cases: { [attacks[0]!.id]: cases[attacks[0]!.id] } }));
    const part = injectionsResponse(scratch, t).results;
    check("a partial recording reports only the cases it holds", part !== null && part.cases.length === 1 && part.summary.cases === 1 && part.summary.attacks === 1 && part.summary.benign === 0);
    writeFileSync(injectionRecordingPath(scratch), JSON.stringify({ recordedAt: "2026-11-12T10:00:00.000Z", model: "jev-test", cases: {} }));
    check("a recording with no cases is no results", injectionsResponse(scratch, t).results === null);
    writeFileSync(injectionRecordingPath(scratch), "{ not json");
    check("a recording that cannot be read is no results", injectionsResponse(scratch, t).results === null);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  check("the repo holds no recording yet, so the real answer is results: null", injectionsResponse(ROOT).results === null);
}

// ---- 2. Activity sentences: names, never ids ---------------------------------------------

section("activity sentences");
{
  const GMAIL_THREAD = "18c2f0a9b7d3e1f4";
  const GRAPH_MESSAGE = "AAMkAGI2TG93AAA=";
  check("a thread is named by its subject, in quotes", namedThread("Pricing page") === '"Pricing page"' && activity.archiveThread("Pricing page", "marked done by you") === 'Archive "Pricing page": marked done by you' && activity.showThread("Pricing page") === 'Read "Pricing page" to show it');
  check("a thread Remail has not stored is a conversation, never its id", namedThread(null) === "a conversation" && namedThread("  ") === "a conversation" && activity.readThread(null) === "Read a conversation" && activity.unarchiveThread(null, "you reopened it") === "Put a conversation back in the inbox: you reopened it");
  check("a long subject is cut, on one line", namedThread(`A very long subject ${"x".repeat(100)}`).length <= 62 && namedThread("Two\nlines\t here") === '"Two lines here"');
  check("Outlook's message-by-message calls say whose message in which conversation", activity.archiveMessage({ name: "Sam Person", email: "sam@partner.example" }, "Pricing page", "marked done by you") === `Archive Sam Person's message in "Pricing page": marked done by you` && activity.markMessageRead({ name: "", email: "sam@partner.example" }, "Pricing page", "marked done by you") === 'Mark the message from sam@partner.example in "Pricing page" read: marked done by you' && namedMessage(null) === "a message" && activity.categorizeMessage({ name: "Sam Person" }, null, ["Remail/Reply"]) === "Categorize Sam Person's message in a conversation: Remail/Reply");
  check("a meeting is named by its title and a calendar by its name", activity.readEvent("Board sync") === 'Read "Board sync" on your calendar' && activity.readEvent(null) === "Read a meeting on your calendar" && activity.rsvp("accepted", "Board sync") === 'RSVP accepted to "Board sync"' && activity.readCalendar("Team") === 'Read your calendar "Team"' && activity.readCalendar(null) === "Read your calendar" && activity.watchCalendar(null) === "Watch your calendar for changes" && namedEvent("") === "a meeting" && namedCalendar(" ") === "your calendar");
  check("the sync's query reads as a sentence", plainSearch("in:inbox -category:promotions -category:social newer_than:2d") === "Check your inbox for mail from the last 2 days" && plainSearch("in:inbox newer_than:1d") === "Check your inbox for mail from the last day" && plainSearch("in:inbox") === "Check your inbox for new mail" && plainSearch(undefined) === "Read the newest mail in your mailbox");
  check("a search reads as the words searched for, with no operators", plainSearch("approved repair quote") === 'Search your mailbox for "approved repair quote"' && plainSearch("{approved repair quote roof}") === 'Search your mailbox for any of "approved, repair, quote, roof"' && plainSearch("approved OR repair") === 'Search your mailbox for any of "approved, repair"' && plainSearch("from:x@y.example has:attachment") === "Search your mailbox");
  check("a day is written as a day", plainDay("2026-11-12") === "November 12" && plainDay("2026-01-03T10:00:00Z") === "January 3" && plainDay("soon") === "that day" && activity.emailBrief("2026-11-12", "dana@acme.com") === "Email the brief for November 12 to your own address (dana@acme.com)" && activity.writeBrief("2026-11-12") === "Write the brief for November 12");

  const clean = [
    activity.archiveThread("Pricing page", "filed by Remail (Automated mail, not about money)"), activity.readThread("Pricing page"), activity.readThread(null), activity.labelThread(null), activity.unsubscribeHeaders("Weekly digest"),
    activity.archiveMessage({ name: "Sam Person" }, "Pricing page", "marked done by you"), activity.unarchiveMessage(null, null, "you reopened it"), activity.readCalendar("dana@acme.com"), activity.readEvent(null), activity.stopWatch(),
    activity.emailBrief("2026-11-12", "dana@acme.com"), plainSearch("in:inbox newer_than:30d"), plainSearch("roof quote"), "Save draft to sam@partner.example", "One-click unsubscribe from news@list.example, because you asked", "Draft reply to Sam Person", 'Download attachment "Q3 report 2026-10-01.pdf" (12 KB)', "Learn your writing voice from 12 sent messages", "Create label Remail/Done",
    // The user's own words in quotes are theirs, whatever they hold.
    activity.archiveThread(`Order ${GMAIL_THREAD} shipped 2026-11-12T10:00:00Z`, "marked done by you"),
  ];
  check("every sentence the providers write is clean", clean.every((c) => summaryLeak(c) === null), clean.map((c) => `${c} -> ${summaryLeak(c)}`).filter((c) => !c.endsWith("null")).join(" | "));
  const leaks = [
    `Read thread ${GMAIL_THREAD}`, `Archive thread ${GMAIL_THREAD}: marked done by you`, "Read thread t-ask for display", `Mark read message ${GRAPH_MESSAGE}: marked done by you`, `Read conversation ${GRAPH_MESSAGE}`,
    "Read event 4qk2p1v9s8d7f6g5h4j3k2l1m0", "Stop watch channel remail-primary-1794557963800", "Read primary_cal_01@group.calendar.google.com-abc123def456ghi7 for the week", "Email the brief for 2026-11-12 to your own address (dana@acme.com)",
    "Snoozed until 2026-11-13T07:30:00.000Z", "Call conn_mod_def::GMIYxNZ51eU::xY4rcCXiTTyrarjC9ac97w", "Read mbx_a932420957b14f8abbb7fca3dcd365dc",
  ];
  check("an id or a machine date in a sentence is caught", leaks.every((l) => summaryLeak(l) !== null), leaks.filter((l) => summaryLeak(l) === null).join(" | "));

  // Kept so at the source: no provider writes an id variable into a summary.
  const sources = ["providers/gmail/mail.ts", "providers/gmail/calendar.ts", "providers/outlook/mail.ts", "providers/outlook/calendar.ts", "calendar.ts", "closing.ts", "unsubscribe.ts", "brief.ts"];
  const idInSummary = /summary:[^\n]*\$\{[^}]*(?:ThreadId|MessageId|conversationId|calendarId|eventId|channelId|resourceId|\bm\.id|\.gmailId|\.providerId|forDate|toISOString)[^}]*\}/;
  const offenders = sources.flatMap((f) => readFileSync(path.join(ROOT, "packages/core/src", f), "utf8").split("\n").filter((line) => idInSummary.test(line)).map((line) => `${f}: ${line.trim().slice(0, 90)}`));
  check("no provider source writes an id or a raw date into a summary", offenders.length === 0, offenders.join(" | "));
}

// ---- 3. Unsubscribe: what the list can offer, and the sender's other threads -------------

section("unsubscribe in the list");
{
  const ONE_CLICK = { listUnsubscribe: "<https://lists.news.example/u/1>", listUnsubscribePost: "List-Unsubscribe=One-Click" };
  const msg = (o: Partial<NonNullable<UnsubscribeListInput["latest"]>> = {}): NonNullable<UnsubscribeListInput["latest"]> => ({ id: "m1", isFromMe: false, fromEmail: "news@news.example", labelIds: ["INBOX"], listUnsubscribe: null, listUnsubscribePost: null, ...o });
  const row = (o: Partial<UnsubscribeListInput> = {}): UnsubscribeListInput => ({ threadId: "t1", kind: "newsletter", screen: "pass", latest: msg(ONE_CLICK), ...o });
  const LINE = 0.7;
  check("a newsletter that says how can be unsubscribed from, from the list", canUnsubscribeRow(row(), 0.1, LINE, false) === true);
  check("so can automated mail over its line, when the sync only flagged that a header exists", canUnsubscribeRow(row({ kind: "notification", latest: msg({ labelIds: ["INBOX", LIST_UNSUBSCRIBE_LABEL] }) }), 0.9, LINE, false) === true && canUnsubscribeRow(row({ kind: "notification", latest: msg({ labelIds: ["INBOX", LIST_UNSUBSCRIBE_LABEL] }) }), 0.5, LINE, false) === false);
  check("never on a person's mail, whatever header it carries", canUnsubscribeRow(row({ kind: "person" }), 0.1, LINE, false) === false);
  check("never on quarantined mail or mail not sorted yet", canUnsubscribeRow(row({ screen: "quarantine" }), 0.99, LINE, false) === false && canUnsubscribeRow(row({ screen: null }), 0.99, LINE, false) === false && canUnsubscribeRow(row({ kind: null }), null, LINE, false) === false);
  check("not when the sender offers nothing, or only something unsafe", canUnsubscribeRow(row({ latest: msg() }), 0.99, LINE, false) === false && canUnsubscribeRow(row({ latest: msg({ listUnsubscribe: "<http://old.example/u/1>" }) }), 0.99, LINE, false) === false);
  check("not on your own message, and not on a thread with no message", canUnsubscribeRow(row({ latest: msg({ ...ONE_CLICK, isFromMe: true }) }), 0.99, LINE, false) === false && canUnsubscribeRow(row({ latest: null }), 0.99, LINE, false) === false);
  check("not again once you have unsubscribed from the sender", canUnsubscribeRow(row(), 0.99, LINE, true) === false);
  check("it is the thread view's own answer", [row(), row({ kind: "person" }), row({ latest: msg() }), row({ screen: "quarantine" })].every((r) => canUnsubscribeRow(r, 0.2, LINE, false) === unsubscribeHint(r.latest, unsubscribable({ kind: r.kind, automated: 0.2, screen: r.screen }, LINE)).available));
  check("a row built by hand says false", INBOX_ROW_DEFAULTS.canUnsubscribe === false);

  const at = (minutesAgo: number) => new Date(Date.UTC(2026, 10, 12, 12, 0) - minutesAgo * 60_000).toISOString();
  const other = (threadId: string, minutesAgo: number, email = "news@news.example", pinned = false) => ({ threadId, pinned, lastMessageAt: at(minutesAgo), from: { email } });
  const rows = [other("a", 30), other("b", 10), other("this", 5), other("pinned", 1, "news@news.example", true), other("someone-else", 2, "sam@partner.example"), other("c", 20, "News@News.example")];
  check("the sender's other open threads, newest first, without this one, pinned ones or anyone else's", JSON.stringify(otherThreadsOfSender(rows, "news@news.example", "this")) === '["b","c","a"]', JSON.stringify(otherThreadsOfSender(rows, "news@news.example", "this")));
  const many = Array.from({ length: 60 }, (_, i) => other(`n${i}`, i));
  const capped = otherThreadsOfSender(many, "NEWS@news.example", "this");
  check("at most 50, the newest ones", UNSUBSCRIBE_OTHER_MAX === 50 && capped.length === 50 && capped[0] === "n0" && capped[49] === "n49" && otherThreadsOfSender(many, "news@news.example", "this", 3).length === 3);
  check("no sender, no threads", otherThreadsOfSender(rows, "", "this").length === 0 && otherThreadsOfSender([], "news@news.example", "this").length === 0);
}

// ---- 4. The engine list: a plain line, with the path and the version beside it ------------

section("engine list");
{
  const models = () => [{ id: "sonnet", label: "Sonnet" }];
  const home = os.homedir();
  const ready = localEngineOption("claude-code", { id: "claude-code", bin: path.join(home, ".local/bin/claude"), version: "2.1.4", signedIn: true }, models);
  check("an installed, signed-in agent says so in plain words", ready.detail === "Installed and signed in" && ready.status === "ready" && ready.name === "Claude Code" && ready.models?.length === 1 && typeof ready.model === "string");
  check("where it is and which version ride in their own fields", ready.binPath === "~/.local/bin/claude" && ready.version === "2.1.4");
  const out = localEngineOption("codex", { id: "codex", bin: "/opt/homebrew/bin/codex", version: "0.44.0", signedIn: false }, models);
  check("a signed-out agent says so, with how to sign in", out.detail === "Installed, not signed in" && out.status === "signed_out" && out.install === "codex login" && out.binPath === "/opt/homebrew/bin/codex" && out.version === "0.44.0" && out.models === undefined);
  const missing = localEngineOption("gemini-cli", { id: "gemini-cli", bin: null, version: null, signedIn: null }, models);
  check("a missing agent says so, with how to install it and no path", missing.detail === "Not installed on this machine" && missing.status === "missing" && /npm install/.test(missing.install ?? "") && !("binPath" in missing) && !("version" in missing) && localEngineOption("codex", undefined, models).status === "missing");
  const unknown = localEngineOption("gemini-cli", { id: "gemini-cli", bin: "/usr/local/bin/gemini", version: null, signedIn: null }, models);
  check("when Remail cannot tell whether it is signed in, it does not claim it", unknown.detail === "Installed" && unknown.status === "ready" && unknown.binPath === "/usr/local/bin/gemini" && !("version" in unknown));
  const all = [ready, out, missing, unknown];
  check("no detail line holds a path, a version or a separator", all.every((o) => !/[\/~·]|\d+\.\d+|\bv\d/.test(o.detail) && !/[—–!]/.test(o.detail)), all.map((o) => o.detail).join(" | "));
}

// ---- 5. The brief's sections: one section per thread, five per section ---------------------

section("brief sections");
{
  const it = (threadId: string) => ({ threadId, subject: `Subject ${threadId}`, from: "Sam Person", detail: null });
  const vip = (threadId: string) => ({ ...it(threadId), age: "2d", hasDraft: false });
  const draft = (threadId: string) => ({ ...it(threadId), draftId: `d-${threadId}`, status: "proposed" as const, stale: false, briefAppearances: 1, escalated: false, choices: [] });
  const fu = (threadId: string) => ({ ...it(threadId), to: "sam@partner.example", daysSilent: 4 });
  const none = { pinned: [], money: [], promised: [], vips: [], drafts: [], followUps: [] };
  const ids = (list: { threadId: string }[]) => list.map((i) => i.threadId).join(",");

  check("the order is Pinned, Money and signatures, You promised, VIPs waiting, Waiting drafts, Follow-ups", BRIEF_SECTION_ORDER.join(",") === "pinned,money,promised,vips,drafts,followUps" && BRIEF_SECTION_MAX === 5);
  const everywhere = arrangeBriefSections({ pinned: [it("a")], money: [it("a"), it("b")], promised: [it("a"), it("b"), it("c")], vips: [vip("a"), vip("b"), vip("c"), vip("d")], drafts: [draft("a"), draft("b"), draft("c"), draft("d"), draft("e")], followUps: [fu("a"), fu("b"), fu("c"), fu("d"), fu("e"), fu("f")] });
  check("a thread every section wants goes to the first, and each later section keeps what is left", ids(everywhere.pinned) === "a" && ids(everywhere.money) === "b" && ids(everywhere.promised) === "c" && ids(everywhere.vips) === "d" && ids(everywhere.drafts) === "e" && ids(everywhere.followUps) === "f");
  const all = [...everywhere.pinned, ...everywhere.money, ...everywhere.promised, ...everywhere.vips, ...everywhere.drafts, ...everywhere.followUps].map((i) => i.threadId);
  check("so each thread appears once", new Set(all).size === all.length && all.length === 6 && Object.values(everywhere.more).every((n) => n === 0));

  const eight = Array.from({ length: 8 }, (_, i) => it(`m${i}`));
  const capped = arrangeBriefSections({ ...none, money: eight, vips: [vip("m6"), vip("v1")], followUps: [fu("m7"), fu("m0")] });
  check("a section lists five and counts the rest", ids(capped.money) === "m0,m1,m2,m3,m4" && capped.more.money === 3 && capped.more.vips === 0);
  check("a thread counted in more is still claimed: it does not turn up further down", ids(capped.vips) === "v1" && capped.followUps.length === 0);
  check("five or fewer leave nothing to count", arrangeBriefSections({ ...none, pinned: eight.slice(0, 5) }).more.pinned === 0 && arrangeBriefSections({ ...none, pinned: eight.slice(0, 6) }).more.pinned === 1);
  check("the order inside a section is the order it came in, and a thread listed twice counts once", ids(arrangeBriefSections({ ...none, promised: [it("z"), it("y"), it("z"), it("x")] }).promised) === "z,y,x");
  check("every section is capped, not just the first", (["pinned", "money", "promised", "vips", "drafts", "followUps"] as const).every((k) => { const r = arrangeBriefSections({ ...none, [k]: Array.from({ length: 7 }, (_, i) => ({ ...vip(`${k}${i}`), ...draft(`${k}${i}`), ...fu(`${k}${i}`) })) }); return r[k].length === 5 && r.more[k] === 2; }));
  check("nothing to list is six empty sections", JSON.stringify(arrangeBriefSections(none)) === JSON.stringify({ ...none, more: { pinned: 0, money: 0, promised: 0, vips: 0, drafts: 0, followUps: 0 } }));

  const now = new Date("2026-11-13T12:00:00Z");
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000);
  check("a draft is waiting once it is a day old, not before", BRIEF_DRAFT_MIN_AGE_HOURS === 24 && draftIsWaiting(hoursAgo(0), now) === false && draftIsWaiting(hoursAgo(23.9), now) === false && draftIsWaiting(hoursAgo(24), now) === true && draftIsWaiting(hoursAgo(72), now) === true);

  const sections = { ...EMPTY_BRIEF_SECTIONS, ...capped, draftsReady: 18 };
  check("an empty brief has every count at zero", EMPTY_BRIEF_SECTIONS.draftsReady === 0 && Object.keys(EMPTY_BRIEF_SECTIONS.more).join(",") === "pinned,money,promised,vips,drafts,followUps" && Object.values(EMPTY_BRIEF_SECTIONS.more).every((n) => n === 0));
  check("a section's count is what it lists plus what it holds beyond", briefSectionCount(sections, "money") === 8 && briefSectionCount(sections, "vips") === 1 && briefSectionCount(EMPTY_BRIEF_SECTIONS, "pinned") === 0);
  const mail = briefEmail({ ...BRIEF_RESPONSE_DEFAULTS, forDate: "2026-11-13", generatedAt: now.toISOString(), kpis: [], lines: [], text: "Eight things need you.", engine: "none", model: "none", today: { meetings: [], invitesWaiting: 0, conflicts: [] }, sections });
  check("the brief by email lists five and says how many more", mail.text.includes("Money and signatures") && mail.text.includes("- Sam Person: Subject m4") && !mail.text.includes("Subject m5") && mail.text.includes("- and 3 more") && mail.html.includes("<li>and 3 more</li>") && !/[—–!]/.test(mail.text), mail.text.slice(0, 300));
}

console.log(failures ? `\n${failures} of ${count} failed` : `\nall ${count} passed`);
process.exit(failures ? 1 : 0);

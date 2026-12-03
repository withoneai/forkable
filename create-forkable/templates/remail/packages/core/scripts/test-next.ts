// Pure tests for Next (docs/NEXT.md): which rows are in the queue, their order, the numbered options and
// Remail's pick, the two lines of a card, and the two-answer parse. No database, no network, no keys.
// Run: pnpm test   (or: pnpm exec tsx scripts/test-next.ts)
import { API_DRAFT_DEFAULTS, INBOX_ROW_DEFAULTS, NEXT_MAX_OPTIONS, buildNextQueue, fillFromLabels, nextHandoffOf, compareNext, screenOutIsPick, wantsTwoAnswers, gistOf, nextGroupOf, nextOptions, wantsOf, type ApiDraft, type InboxRow } from "../src/index.js";
import { parseTwoAnswers } from "../src/writer/index.js";

let failures = 0;
let count = 0;
function check(name: string, ok: boolean, detail?: string) {
  count++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}
const section = (title: string) => console.log(`\n# ${title}`);

let n = 0;
function row(over: Partial<InboxRow> = {}): InboxRow {
  n++;
  return {
    threadId: `mb:t${n}`, lane: "reply", subject: `Subject ${n}`, snippet: "", from: { name: "Priya Nair", email: "priya@northwind.example" },
    lastMessageAt: new Date(Date.UTC(2026, 10, 1, 12, n)).toISOString(), messageCount: 1, priority: 50, confidence: 0.9, check: false, checkReason: null,
    goal: null, vip: null, kind: "person", needsReply: true, urgency: 1, summary: null, hasDraft: false, screen: "pass", snoozedUntil: null,
    replyLater: false, unread: true, invite: null, followUpDue: false, ...INBOX_ROW_DEFAULTS, ...over,
  } as InboxRow;
}
function draft(over: Partial<ApiDraft> = {}): ApiDraft {
  return { id: "drf_1", to: ["priya@northwind.example"], subject: "Re: x", body: "Hi Priya,\n\nYes.\n\nDana", engine: "local", model: "m", status: "proposed", validator: { ok: true, reasons: [] }, updatedAt: new Date().toISOString(), ...API_DRAFT_DEFAULTS, ...over };
}

section("who is in the queue");
{
  check("a reply owed is in", nextGroupOf(row()) === "reply");
  check("a VIP FYI that needs nothing is out", nextGroupOf(row({ lane: "vip", needsReply: false })) === null);
  check("a VIP thread with open money is in", nextGroupOf(row({ lane: "vip", needsReply: false, moneyOpen: true })) === "vip");
  check("a goal with a pending invite is in", nextGroupOf(row({ lane: "goals", needsReply: false, invite: { eventId: "e1", state: "pending" } })) === "goals");
  check("an answered invite alone is out", nextGroupOf(row({ lane: "goals", needsReply: false, invite: { eventId: "e1", state: "answered" } })) === null);
  check("Other is out", nextGroupOf(row({ lane: "other", needsReply: true })) === null);
  check("Other with a due follow-up is in, as a follow-up", nextGroupOf(row({ lane: "other", needsReply: false, followUpDue: true })) === "follow_up");
  check("pinned Other is in, first", nextGroupOf(row({ lane: "other", needsReply: false, pinned: true })) === "pinned");
  check("a new sender is in", nextGroupOf(row({ lane: "screener" })) === "new_sender");
  check("open money in Other is in, in its own group", nextGroupOf(row({ lane: "other", needsReply: false, money: true, moneyOpen: true })) === "money");
  check("money that is settled (no moneyOpen) in Other stays out", nextGroupOf(row({ lane: "other", needsReply: false, money: true, moneyOpen: false })) === null);
  check("open money in Needs reply stays in its lane group", nextGroupOf(row({ lane: "reply", moneyOpen: true })) === "reply");
  check("done is out", nextGroupOf(row({ done: true })) === null);
  check("quarantined is out", nextGroupOf(row({ screen: "quarantine" })) === null);
  check("snoozed into the future is out", nextGroupOf(row({ snoozedUntil: new Date(Date.now() + 3600_000).toISOString() })) === null);
  check("a snooze that ran out is back", nextGroupOf(row({ snoozedUntil: new Date(Date.now() - 1000).toISOString() })) === "reply");
}

section("order");
{
  const items = [
    row({ threadId: "a", lane: "screener", priority: 90 }),
    row({ threadId: "b", lane: "reply", priority: 40 }),
    row({ threadId: "c", lane: "vip", priority: 10 }),
    row({ threadId: "d", lane: "goals", priority: 70 }),
    row({ threadId: "e", lane: "reply", priority: 80 }),
    row({ threadId: "f", lane: "other", needsReply: false, pinned: true, priority: 0 }),
    row({ threadId: "g", lane: "other", needsReply: false, followUpDue: true, priority: 99 }),
    row({ threadId: "h", lane: "other", needsReply: false, priority: 99 }),
    row({ threadId: "m", lane: "other", needsReply: false, money: true, moneyOpen: true, priority: 60 }),
  ].map((r) => ({ row: r, mailboxId: "mb", draft: null, summary: null, gist: null, ask: null }));
  const ids = buildNextQueue(items).map((c) => c.threadId).join(",");
  check("pinned, VIP, Goals, Needs reply, open money, follow-ups, new senders; quiet Other left out", ids === "f,c,d,e,b,m,g,a", ids);
  const goal = (id: string, position: number) => ({ id, title: id, shortTitle: id, position });
  const goals = buildNextQueue([
    { row: row({ threadId: "second-high", lane: "goals", priority: 90, goal: goal("g2", 1) }), mailboxId: "mb", draft: null, summary: null, gist: null, ask: null },
    { row: row({ threadId: "first-low", lane: "goals", priority: 20, goal: goal("g1", 0) }), mailboxId: "mb", draft: null, summary: null, gist: null, ask: null },
  ]).map((c) => c.threadId).join(",");
  check("Goals cards follow your goal order above the score", goals === "first-low,second-high", goals);
  const same = buildNextQueue([
    { row: row({ threadId: "old", priority: 50, lastMessageAt: "2026-11-01T10:00:00.000Z" }), mailboxId: "mb", draft: null, summary: null, gist: null, ask: null },
    { row: row({ threadId: "new", priority: 50, lastMessageAt: "2026-11-02T10:00:00.000Z" }), mailboxId: "mb", draft: null, summary: null, gist: null, ask: null },
  ]).map((c) => c.threadId).join(",");
  check("same priority: the newest message first", same === "new,old", same);
}

section("options and Remail's pick");
{
  const one = nextOptions({ row: row(), draft: draft(), ask: "Send your position by tomorrow." });
  check("a draft is option 1 and the pick", one.options[0]?.kind === "send" && one.pick === 0);
  check("Done and Snooze are always there", one.options.some((o) => o.kind === "done") && one.options.some((o) => o.kind === "snooze"));
  check("no Offer times when the ask is not about meeting", !one.options.some((o) => o.kind === "offer_times"));
  check("no Write when there is a draft", !one.options.some((o) => o.kind === "write"));

  const two = nextOptions({ row: row(), draft: draft({ options: [{ label: "Yes, Thursday works", body: "a" }, { label: "Not this quarter", body: "b" }] }), ask: "Pick a day for a call." });
  const sends = two.options.filter((o) => o.kind === "send");
  check("two answers are options 1 and 2", sends.length === 2 && two.options[0]?.kind === "send" && two.options[1]?.kind === "send");
  check("the first answer is the pick", two.pick === 0);
  check("each answer is labeled", two.options[1]?.label === 'Send "Not this quarter"', two.options[1]?.label);
  check("Offer times when the ask is about meeting and there is a draft", two.options.some((o) => o.kind === "offer_times"));

  const none = nextOptions({ row: row(), draft: null, ask: null });
  check("no draft and a reply owed: Write a reply is the pick", none.options[none.pick ?? -1]?.kind === "write");
  const sent = nextOptions({ row: row(), draft: draft({ status: "sent" }), ask: null });
  check("a sent draft is not offered", !sent.options.some((o) => o.kind === "send"));

  const invite = nextOptions({ row: row({ lane: "goals", needsReply: false, invite: { eventId: "ev1", state: "pending" } }), draft: null, ask: "Confirm attendance" });
  const rsvps = invite.options.filter((o) => o.kind === "rsvp");
  check("an invite offers Yes, No, Maybe", rsvps.length === 3);
  check("Yes is the pick on an invite", invite.options[invite.pick ?? -1]?.id === "rsvp-yes");
  check("an invite gets no Write", !invite.options.some((o) => o.kind === "write"));

  const person = nextOptions({ row: row({ lane: "screener", kind: "person" }), draft: draft(), ask: null });
  check("a new sender: Let in is the pick, before the draft", person.options[0]?.kind === "let_in" && person.pick === 0);
  check("a new sender has no Done", !person.options.some((o) => o.kind === "done"));
  const cold = nextOptions({ row: row({ lane: "screener", kind: "cold_pitch" }), draft: null, ask: null, pitch: 0.98 });
  check("a sure cold pitch: Screen out is the pick", cold.options[cold.pick ?? -1]?.kind === "screen_out");
  const unsure = nextOptions({ row: row({ lane: "screener", kind: "cold_pitch" }), draft: null, ask: null, pitch: 0.59 });
  check("a person Jev only half thinks is pitching (0.59): Let in is the pick", unsure.options[unsure.pick ?? -1]?.kind === "let_in");
  const pushedStranger = nextOptions({ row: row({ lane: "screener", kind: "person" }), draft: null, ask: null, pushed: true });
  check("a stranger who pushed: Screen out is the pick", pushedStranger.options[pushedStranger.pick ?? -1]?.kind === "screen_out");
  check("automated mail from a new sender: Screen out", screenOutIsPick({ kind: "newsletter" }, null, false));
  check("a cold pitch with no probability stored still counts as one", screenOutIsPick({ kind: "cold_pitch" }, null, false));
  const money = nextOptions({ row: row({ lane: "other", needsReply: false, money: true, moneyOpen: true }), draft: null, ask: "Sign the services agreement by Friday" });
  check("open money with no reply owed: Open it is the pick, then Done and Snooze, no Write", money.options[money.pick ?? -1]?.kind === "open" && money.options.some((o) => o.kind === "done") && money.options.some((o) => o.kind === "snooze") && !money.options.some((o) => o.kind === "write"));
  const moneyReply = nextOptions({ row: row({ lane: "reply", moneyOpen: true }), draft: null, ask: null });
  check("open money that owes a reply: Write a reply, no Open it", moneyReply.options[moneyReply.pick ?? -1]?.kind === "write" && !moneyReply.options.some((o) => o.kind === "open"));

  const fu = nextOptions({ row: row({ lane: "other", needsReply: false, followUpDue: true }), draft: null, ask: null });
  check("a due follow-up: Write a follow-up is the pick", fu.options[fu.pick ?? -1]?.label === "Write a follow-up");
  const fyi = nextOptions({ row: row({ lane: "other", needsReply: false, pinned: true }), draft: null, ask: null });
  check("nothing to write or open: Done is the pick", fyi.options[fyi.pick ?? -1]?.kind === "done");
  check("never more than nine options", [one, two, none, invite, person, cold].every((o) => o.options.length <= NEXT_MAX_OPTIONS));
  check("option ids are unique on a card", [one, two, invite, person].every((o) => new Set(o.options.map((x) => x.id)).size === o.options.length));
}

section("hand-offs");
{
  const api = (state: "working" | "ready" | "stuck" | "done" | "cancelled", over: Record<string, unknown> = {}) => ({
    id: "hof_1", state, live: true, line: `line ${state}`, returnedAt: state === "working" ? null : new Date().toISOString(), goal: "Follow up if Richard has not answered.",
    question: state === "stuck" ? "Which term?" : null, summary: state === "done" ? "Richard confirmed." : null, draftId: state === "ready" ? "drf_1" : null, log: [], ...over,
  }) as Parameters<typeof nextHandoffOf>[0];
  const chip = (state: "working" | "ready" | "stuck" | "done") => ({ id: "hof_1", state, chip: state, line: `line ${state}` });
  check("a working hand-off is not in Next", nextGroupOf(row({ handoff: chip("working") })) === null);
  check("a ready one is back, first after pins", nextGroupOf(row({ lane: "vip", handoff: chip("ready") })) === "handed_back");
  check("a pinned one that came back stays pinned", nextGroupOf(row({ pinned: true, handoff: chip("stuck") })) === "pinned");
  check("a done one is back even in Other with nothing owed", nextGroupOf(row({ lane: "other", needsReply: false, handoff: chip("done") })) === "handed_back");
  check("working and cancelled give no card shape", nextHandoffOf(api("working")) === null && nextHandoffOf(api("cancelled")) === null);
  check("a cleared hand-off gives none", nextHandoffOf(api("done", { live: false })) === null);
  const order = buildNextQueue([
    { row: row({ threadId: "vip", lane: "vip", priority: 99 }), mailboxId: "mb", draft: null, summary: null, gist: null, ask: null },
    { row: row({ threadId: "back", lane: "reply", priority: 5, handoff: chip("stuck") }), mailboxId: "mb", draft: null, summary: null, gist: null, ask: null, handoff: nextHandoffOf(api("stuck")) },
    { row: row({ threadId: "pin", lane: "other", needsReply: false, pinned: true }), mailboxId: "mb", draft: null, summary: null, gist: null, ask: null },
  ]).map((c) => c.threadId).join(",");
  check("order: pinned, handed back, then VIPs", order === "pin,back,vip", order);
  const ready = nextOptions({ row: row({ handoff: chip("ready") }), draft: draft({ engine: "handoff" }), ask: null, handoff: nextHandoffOf(api("ready")) });
  check("ready to send: 1 sends Remail's draft and is the pick", ready.options[0]?.kind === "send" && ready.pick === 0);
  check("ready to send: edit, take it back, snooze", ["edit", "take_back", "snooze"].every((k) => ready.options.some((o) => o.kind === k)));
  const stuck = nextOptions({ row: row({ handoff: chip("stuck") }), draft: null, ask: null, handoff: nextHandoffOf(api("stuck")) });
  check("stuck: answer is the pick, then take it back and snooze, nothing sends", stuck.options[stuck.pick ?? -1]?.kind === "answer" && stuck.options.some((o) => o.kind === "take_back") && !stuck.options.some((o) => o.kind === "send"));
  const doneCard = nextOptions({ row: row({ handoff: chip("done") }), draft: null, ask: null, handoff: nextHandoffOf(api("done")) });
  check("handed back: Done is the pick, then reply and hand off again", doneCard.options[doneCard.pick ?? -1]?.kind === "done" && doneCard.options.some((o) => o.kind === "write") && doneCard.options.some((o) => o.kind === "handoff" && o.again === true));
  // Remail's pick is never Done while an unsent draft waits on the thread (docs/ONBOARDING.md, round 3).
  const doneWithDraft = nextOptions({ row: row({ handoff: chip("done") }), draft: draft({}), ask: null, handoff: nextHandoffOf(api("done")) });
  check("handed back with a draft still waiting: the pick opens the draft, never Done", doneWithDraft.options[doneWithDraft.pick ?? -1]?.kind === "edit" && doneWithDraft.options.some((o) => o.kind === "send") && doneWithDraft.options.some((o) => o.kind === "done"));
  const sentDraft = nextOptions({ row: row({ handoff: chip("done") }), draft: draft({ status: "sent" }), ask: null, handoff: nextHandoffOf(api("done")) });
  check("a draft already sent does not count: Done is the pick again", sentDraft.options[sentDraft.pick ?? -1]?.kind === "done");
  const offer = nextOptions({ row: row(), draft: draft(), ask: null });
  check("a reply owed offers Hand off to Remail", offer.options.some((o) => o.kind === "handoff"));
  check("Hand off is never the pick", offer.options[offer.pick ?? -1]?.kind !== "handoff");
  check("no Hand off on a stranger who pushed", !nextOptions({ row: row({ lane: "reply" }), draft: null, ask: null, pushed: true }).options.some((o) => o.kind === "handoff"));
  check("no Hand off on a new sender or an invite", !nextOptions({ row: row({ lane: "screener" }), draft: null, ask: null }).options.some((o) => o.kind === "handoff")
    && !nextOptions({ row: row({ lane: "goals", needsReply: false, invite: { eventId: "e", state: "pending" } }), draft: null, ask: null }).options.some((o) => o.kind === "handoff"));
  check("no Hand off on a VIP FYI that owes nothing", !nextOptions({ row: row({ lane: "vip", needsReply: false }), draft: null, ask: null }).options.some((o) => o.kind === "handoff"));
  check("open money offers Hand off (chase it)", nextOptions({ row: row({ lane: "other", needsReply: false, moneyOpen: true }), draft: null, ask: null }).options.some((o) => o.kind === "handoff"));
}

section("the two lines");
{
  check("the gist wins", gistOf("Priya sent the redlines.", "Long summary. Second sentence.") === "Priya sent the redlines.");
  check("no gist: the summary's first sentence", gistOf(null, "Priya needs your position. She says the rest is clean.") === "Priya needs your position.");
  check("nothing: null", gistOf(null, null) === null);
  check("the ask shows when a reply is owed", wantsOf(row(), "Pick a date") === "Pick a date");
  check("no ask on a thread that needs no reply", wantsOf(row({ needsReply: false }), "Read it") === null);
  check("open money shows its ask", wantsOf(row({ needsReply: false, moneyOpen: true }), "Pay invoice 10482 by Friday") === "Pay invoice 10482 by Friday");
  check("an invite wants an answer", wantsOf(row({ invite: { eventId: "e", state: "pending" } }), null) === "An answer to the invite.");
  check("a new sender with no ask still says what is asked of you", (wantsOf(row({ lane: "screener" }), null) ?? "").startsWith("A first decision"));
}

section("two answers: when");
{
  check("a decision mail gets two answers", wantsTwoAnswers(0.8, false));
  check("under the line it gets one", !wantsTwoAnswers(0.4, false));
  check("not asked (null) never counts as yes", !wantsTwoAnswers(null, false) && !wantsTwoAnswers(undefined, false));
  check("an invite never gets two drafts", !wantsTwoAnswers(0.95, true));
  const base = { screen: { agentAddressed: 0, override: 0, actionRequest: 0, hidden: null, inviteSpam: null }, kind: { choice: "person", confidence: 1, probabilities: {} }, goal: { choice: "none", confidence: 1, probabilities: {} }, needsReply: 0.9, ball: { choice: "me", confidence: 1, probabilities: {} }, urgency: { score: 1, confidence: 1 }, vipByDescription: {}, commitment: 0, automated: null, moneyOrSignature: null, threadState: null, model: "jev-test", inputTokens: 0 } as Parameters<typeof fillFromLabels>[0];
  const filled = fillFromLabels(base, { lane: "reply", decision: true } as Parameters<typeof fillFromLabels>[1]);
  check("a sample label fills decision at 0.9, marked as a label", filled.decision === 0.9 && filled.sources?.decision === "sample-label");
  const kept = fillFromLabels({ ...base, decision: 0.2 }, { lane: "reply", decision: true } as Parameters<typeof fillFromLabels>[1]);
  check("a real answer wins over the label", kept.decision === 0.2);
}

section("two answers: parse");
{
  const ok = parseTwoAnswers('{"answers":[{"label":"Yes, Thursday works","body":"Hi Riley,\\n\\nA works.\\n\\nDana"},{"label":"Go with B","body":"Hi Riley,\\n\\nB is better.\\n\\nDana"}]}');
  check("two answers parse", ok?.length === 2 && ok[0]!.label === "Yes, Thursday works");
  const fenced = parseTwoAnswers('```json\n{"answers":[{"label":"A","body":"x"},{"label":"B","body":"y"}]}\n```');
  check("a fenced answer parses", fenced?.length === 2);
  check("one answer is not two", parseTwoAnswers('{"answers":[{"label":"A","body":"x"}]}') === null);
  check("prose is not two", parseTwoAnswers("Hi Riley, A works.") === null);
  check("an empty body is not an answer", parseTwoAnswers('{"answers":[{"label":"A","body":""},{"label":"B","body":"y"}]}') === null);
  const long = parseTwoAnswers(`{"answers":[{"label":"${"word ".repeat(20)}","body":"x"},{"label":"B — now!","body":"y"}]}`);
  check("labels are cut short and cleaned", !!long && long[0]!.label.split(/\s+/).length <= 6 && !/[—!]/.test(long[1]!.label), long?.map((l) => l.label).join(" | "));
  check("the same answer twice is not two", parseTwoAnswers('{"answers":[{"label":"A","body":"same"},{"label":"B","body":"same"}]}') === null);
}

section("back from Remail: the one that waits on you first");
{
  const back = (id: string, state: "stuck" | "ready" | "done", priority: number) => ({ group: "handed_back" as const, row: row({ threadId: id, priority, lane: "goals", handoff: { id: `h-${id}`, state, chip: null, line: "" } }) });
  const sorted = [back("done", "done", 90), back("ready", "ready", 60), back("stuck", "stuck", 10)].sort(compareNext).map((c) => c.row.threadId);
  check("stuck, then ready to send, then done, whatever their rank", sorted.join() === "stuck,ready,done", sorted.join());
  const twoStuck = [back("low", "stuck", 10), back("high", "stuck", 80)].sort(compareNext).map((c) => c.row.threadId);
  check("rank still decides between two of the same kind", twoStuck.join() === "high,low", twoStuck.join());
}

console.log(`\n${count - failures}/${count} passed`);
if (failures) process.exit(1);

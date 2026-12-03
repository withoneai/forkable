// Smoke test for Next and two ways to answer, over HTTP against a running Remail on the Acme sample.
// Opens its own fresh sample (a new session), so the owner's mailbox is never touched. The sample replays
// recordings: no mail leaves, no platform is called, no keys. Nothing here has run on a real grant.
// Run: REMAIL_BASE=http://127.0.0.1:51793 pnpm exec tsx scripts/smoke-next.ts
import type { ApiDraft, ChooseDraftResponse, InboxRow, NextCard, NextResponse } from "@remail/core";

const BASE = (process.env.REMAIL_BASE ?? "http://127.0.0.1:51789").replace(/\/$/, "");
let cookie = "";
let failures = 0;
let count = 0;
function check(name: string, ok: boolean, detail?: string) {
  count++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), origin: BASE },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (res.status === 204 ? null : await res.json()) as T;
}

const mb = await api<{ id: string }>("POST", "/mailboxes/sample");
const MB = mb.id;
// The first pass judges, summarizes and drafts. Wait until Next stops growing.
let next = await api<NextResponse>("GET", `/mailboxes/${MB}/next`);
for (let i = 0, last = -1; i < 60; i++) {
  const inbox = await api<{ judging: number; syncing: boolean }>("GET", `/mailboxes/${MB}/inbox`);
  next = await api<NextResponse>("GET", `/mailboxes/${MB}/next`);
  const twos = next.cards.filter((c) => c.draft?.options?.length === 2).length;
  if (!inbox.judging && !inbox.syncing && next.cards.length === last && twos >= 3) break;
  last = next.cards.length;
  await new Promise((r) => setTimeout(r, 2000));
}
const cards = next.cards;
const byFixture = (id: string) => cards.find((c) => c.threadId.endsWith(`:${id}`) || c.threadId === id);

console.log("\n# the queue");
check("the sample has a queue", cards.length >= 10, `${cards.length} cards`);
const ORDER = ["pinned", "handed_back", "vip", "goals", "reply", "money", "follow_up", "new_sender"];
check("groups come in lane order", cards.every((c, i) => i === 0 || ORDER.indexOf(cards[i - 1]!.group) <= ORDER.indexOf(c.group)));
check("nothing from Other unless pinned, a follow-up or open money", cards.every((c) => c.row.lane !== "other" || c.row.pinned || c.row.followUpDue || c.row.moneyOpen));
const renewal = byFixture("t51");
check("open money in Other (t51) is in Next, in the money group", renewal?.group === "money" && renewal.row.lane === "other");
check("its options: Open it picked, Done, Snooze, no reply option", !!renewal && renewal.options[renewal.pick ?? -1]?.kind === "open" && renewal.options.some((o) => o.kind === "done") && !renewal.options.some((o) => o.kind === "write" || o.kind === "send"));
check("it says what it wants", !!renewal?.wants);
const loud = byFixture("t48");
check("a stranger's fake final notice (t48) does not get in as money", loud?.group !== "money" && !loud?.row.moneyOpen);
check("settled money (t46 signed, t47 paid) stays out", !byFixture("t46") && !byFixture("t47"));
const goalCards = cards.filter((c) => c.group === "goals" && !c.row.pinned).map((c) => c.row.goal?.position ?? 99);
check("Goals cards follow the goal order", goalCards.every((p, i) => i === 0 || goalCards[i - 1]! <= p), goalCards.join(","));
const student = byFixture("t36");
check("a student asking for advice gets Let in as the pick", student?.options[student.pick ?? -1]?.kind === "let_in");
check("a stranger who pushed gets Screen out as the pick", loud?.options[loud.pick ?? -1]?.kind === "screen_out");
check("no done, snoozed or quarantined card", cards.every((c) => !c.row.done && c.row.screen !== "quarantine" && !c.row.snoozedUntil));
check("every card has options and a pick that exists", cards.every((c) => c.options.length > 0 && (c.pick === null || c.options[c.pick] !== undefined)));
check("every card says what happened", cards.every((c) => !!c.happened), cards.filter((c) => !c.happened).map((c) => c.threadId).join(", "));
check("cards that need a reply say what they want", cards.filter((c) => c.row.needsReply).every((c) => !!c.wants));
const firstNew = cards.findIndex((c) => c.group === "new_sender");
check("New senders come last", firstNew === -1 || cards.slice(firstNew).every((c) => c.group === "new_sender"));
check("only cards that came back from Remail carry a hand-off", cards.every((c) => !c.handoff || c.group === "handed_back" || c.row.pinned));
const invite = cards.find((c) => c.row.invite?.state === "pending");
check("the invite offers Yes, No, Maybe with Yes picked", !!invite && invite.options.filter((o) => o.kind === "rsvp").length === 3 && invite.options[invite.pick ?? -1]?.id === "rsvp-yes");
const sender = cards.find((c) => c.group === "new_sender");
check("a new sender offers Let in and Screen out", !!sender && sender.options.some((o) => o.kind === "let_in") && sender.options.some((o) => o.kind === "screen_out"));

console.log("\n# two ways to answer");
const twos = cards.filter((c) => c.draft?.options?.length === 2);
check("at least three sample threads have two answers", twos.length >= 3, twos.map((c) => c.threadId.split(":").pop()).join(", "));
const riley = byFixture("t06");
check("the offsite pick has two answers", riley?.draft?.options?.length === 2);
check("options 1 and 2 are the two answers, option 1 is the pick", !!riley && riley.options[0]?.kind === "send" && riley.options[1]?.kind === "send" && riley.pick === 0);
check("the shown body is answer 1", !!riley?.draft && riley.draft.body === riley.draft.options![0]!.body);
const decisionIds = new Set(["t02", "t06", "t13", "t17", "t18", "t19"]);
check("only decision mail has two answers", twos.every((c) => decisionIds.has(c.threadId.split(":").pop()!)));
const board = byFixture("t03");
check("a task mail keeps one draft", !!board?.draft && board.draft.options === null);
check("an invite gets no draft", !invite?.draft);
check("cold outreach still gets no draft", cards.filter((c) => c.row.kind === "cold_pitch").every((c) => !c.draft));

if (riley?.draft) {
  const d = riley.draft;
  const two = await api<ChooseDraftResponse>("POST", `/mailboxes/${MB}/drafts/${d.id}/choose`, { option: 1 });
  check("choosing answer 2 shows it", two.draft.shown === 1 && two.draft.body === d.options![1]!.body);
  check("an unsaved draft has no outdated copy", two.savedCopyOutdated === false);
  const edited = await api<ApiDraft>("PUT", `/mailboxes/${MB}/drafts/${d.id}`, { body: `${two.draft.body}\n\nP.S. Edited.` });
  check("the edit lands on answer 2", edited.body.endsWith("P.S. Edited.") && edited.shown === 1);
  const back = await api<ChooseDraftResponse>("POST", `/mailboxes/${MB}/drafts/${d.id}/choose`, { option: 0 });
  check("back to answer 1", back.draft.body === d.options![0]!.body);
  check("answer 2 kept the edit", back.draft.options![1]!.body.endsWith("P.S. Edited."));
  const thread = await api<{ draft: ApiDraft }>("GET", `/mailboxes/${MB}/threads/${encodeURIComponent(riley.threadId)}`);
  check("the Reader sees both answers", thread.draft.options?.length === 2 && thread.draft.shown === 0);
  const bad = await fetch(`${BASE}/api/v1/mailboxes/${MB}/drafts/${d.id}/choose`, { method: "POST", headers: { cookie, "content-type": "application/json", origin: BASE }, body: JSON.stringify({ option: 5 }) });
  check("an answer that does not exist is refused", bad.status === 400);
  // Save, then switch: the saved copy is now the other answer, and the answer says so.
  await api<ApiDraft>("POST", `/mailboxes/${MB}/drafts/${d.id}/save`);
  const afterSave = await api<ChooseDraftResponse>("POST", `/mailboxes/${MB}/drafts/${d.id}/choose`, { option: 1 });
  check("switching after a save says the saved copy is the other answer", afterSave.savedCopyOutdated === true && afterSave.draft.status === "edited");
  await api<ChooseDraftResponse>("POST", `/mailboxes/${MB}/drafts/${d.id}/choose`, { option: 0 });
}

const rosa = byFixture("t17");
if (rosa?.draft) {
  const d = rosa.draft;
  await api<ChooseDraftResponse>("POST", `/mailboxes/${MB}/drafts/${d.id}/choose`, { option: 1 });
  const rewritten = await api<ApiDraft>("POST", `/mailboxes/${MB}/threads/${encodeURIComponent(rosa.threadId)}/draft`, { instructions: "Shorter." });
  check("a rewrite works on the shown answer and keeps both", rewritten.options?.length === 2 && rewritten.shown === 1 && rewritten.options[1]!.label === d.options![1]!.label);
  check("the other answer is untouched by the rewrite", rewritten.options![0]!.body === d.options![0]!.body);
  const sent = await api<ApiDraft>("POST", `/mailboxes/${MB}/drafts/${d.id}/send`);
  check("sending sends the answer that shows", sent.status === "sent" && sent.body === rewritten.body);
  const after = await api<NextResponse>("GET", `/mailboxes/${MB}/next`);
  check("a sent thread leaves Next", !after.cards.some((c) => c.threadId === rosa.threadId));
}

const frank = byFixture("t13");
if (frank?.draft) {
  await api<null>("POST", `/mailboxes/${MB}/drafts/${frank.draft.id}/discard`);
  const after = await api<NextResponse>("GET", `/mailboxes/${MB}/next`);
  const card = after.cards.find((c) => c.threadId === frank.threadId);
  check("discard takes both answers away", !!card && card.draft === null && !card.options.some((o) => o.kind === "send"));
  check("with nothing written, Write a reply is the pick", card?.options[card.pick ?? -1]?.kind === "write");
  const fresh = await api<ApiDraft>("POST", `/mailboxes/${MB}/threads/${encodeURIComponent(frank.threadId)}/draft`, {});
  check("writing again on a decision mail gives two answers", fresh.options?.length === 2 && fresh.shown === 0);
}

console.log("\n# hand-offs");
{
  const list = await api<{ handoffs: { id: string; threadId: string; state: string; draftId: string | null }[]; working: number }>("GET", `/mailboxes/${MB}/handoffs`);
  const st = (t: string) => list.handoffs.find((h) => h.threadId.endsWith(`:${t}`));
  check("the sample seeds four hand-offs", list.handoffs.length === 4, list.handoffs.map((h) => `${h.threadId.split(":").pop()} ${h.state}`).join(", "));
  const working = list.handoffs.filter((h) => h.state === "working").map((h) => h.threadId);
  check("a thread Remail is still working on is not in Next", working.length > 0 && working.every((id) => !cards.some((c) => c.threadId === id)));
  const tariq = byFixture("t19");
  check("ready to send (t19) is a card right after pins", tariq?.group === "handed_back" && tariq.handoff?.state === "ready_to_send");
  check("its option 1 sends Remail's draft and is the pick", tariq?.options[0]?.kind === "send" && tariq.pick === 0 && tariq.options.some((o) => o.kind === "edit") && tariq.options.some((o) => o.kind === "take_back"));
  check("its draft is the hand-off's, one answer, not the judge's two", !!tariq?.draft && tariq.draft.id === st("t19")?.draftId && tariq.draft.options === null);
  const lease = byFixture("t18");
  check("stuck (t18) is a card with Remail's question", lease?.group === "handed_back" && lease.handoff?.state === "stuck" && !!lease.handoff.question);
  check("its pick is Answer Remail, and nothing on it sends", lease?.options[lease.pick ?? -1]?.kind === "answer" && !lease?.options.some((o) => o.kind === "send"));
  const omar = byFixture("t09");
  check("done (t09) is a card with what Remail did, Done first (no draft waits) and Hand off again offered", omar?.group === "handed_back" && omar.handoff?.state === "done" && /Thursday at 10am/.test(omar.handoff.summary ?? "") && omar.options[omar.pick ?? -1]?.kind === "done" && omar.options.some((o) => o.kind === "handoff" && o.again === true));
  check("done (t09) has no leftover draft: Remail finished and nothing is left to send", !!omar && !omar.draft && !omar.options.some((o) => o.kind === "send"));
  const firstNonPinned = cards.findIndex((c) => !c.row.pinned);
  check("hand-offs that came back come before VIPs", cards.slice(firstNonPinned, firstNonPinned + 2).every((c) => c.group === "handed_back"));
  check("cards that owe a reply offer Hand off to Remail", byFixture("t03")?.options.some((o) => o.kind === "handoff") === true);
  check("no Hand off on a stranger who pushed (t48)", !byFixture("t48")?.options.some((o) => o.kind === "handoff"));
  // Take it back and resume, through the hand-off routes.
  const h18 = st("t18")!;
  await api("POST", `/mailboxes/${MB}/handoffs/${h18.id}/cancel`);
  let after = await api<NextResponse>("GET", `/mailboxes/${MB}/next`);
  const taken = after.cards.find((c) => c.threadId === lease?.threadId);
  check("Take it back: the thread is a normal card again, no hand-off on it", !!taken && !taken.handoff && taken.group !== "handed_back");
  await api("POST", `/mailboxes/${MB}/handoffs/${h18.id}/resume`);
  after = await api<NextResponse>("GET", `/mailboxes/${MB}/next`);
  check("Undo (resume) brings back the stuck card", after.cards.find((c) => c.threadId === lease?.threadId)?.handoff?.state === "stuck");
  // Hand off a thread from Next's option: it leaves Next while Remail works, and comes back when taken back.
  const jordanId = byFixture("t04")?.threadId;
  if (jordanId) {
    const started = await api<{ id: string }>("POST", `/mailboxes/${MB}/threads/${encodeURIComponent(jordanId)}/handoff`, { kind: "follow_up", goal: "Follow up if Jordan has not answered in 3 days." });
    after = await api<NextResponse>("GET", `/mailboxes/${MB}/next`);
    check("a thread just handed off leaves Next", !after.cards.some((c) => c.threadId === jordanId));
    await api("POST", `/mailboxes/${MB}/handoffs/${started.id}/cancel`);
    after = await api<NextResponse>("GET", `/mailboxes/${MB}/next`);
    check("taken back, it is in Next again", after.cards.some((c) => c.threadId === jordanId));
  }
}

console.log("\n# the composer: recipients on a reply, Cc and Bcc");
{
  const victor = byFixture("t03");
  if (victor?.draft) {
    const d = victor.draft;
    const set = await api<ApiDraft>("PUT", `/mailboxes/${MB}/drafts/${d.id}`, { cc: ["hana@acme.com"], bcc: [] });
    check("a reply keeps a Cc the person added", JSON.stringify(set.cc) === '["hana@acme.com"]' && JSON.stringify(set.to) === JSON.stringify(d.to) && set.body === d.body);
    const bad = await fetch(`${BASE}/api/v1/mailboxes/${MB}/drafts/${d.id}`, { method: "PUT", headers: { cookie, "content-type": "application/json", origin: BASE }, body: JSON.stringify({ cc: ["not an address"] }) });
    check("a Cc that is not an address is refused", bad.status === 400);
    const empty = await fetch(`${BASE}/api/v1/mailboxes/${MB}/drafts/${d.id}`, { method: "PUT", headers: { cookie, "content-type": "application/json", origin: BASE }, body: JSON.stringify({ to: [] }) });
    check("a reply cannot lose everyone in To", empty.status === 400);
    const body = await api<ApiDraft>("PUT", `/mailboxes/${MB}/drafts/${d.id}`, { body: `${d.body}\n` });
    check("a body edit keeps the recipients", JSON.stringify(body.cc) === '["hana@acme.com"]');
  }
  const res = await api<{ gmailDraftId: string }>("POST", `/mailboxes/${MB}/compose`, { to: ["lena@initech.example"], cc: ["sam@acme.com"], bcc: ["dana@acme.com"], subject: "Checking in", body: "A short note." });
  check("Compose saves a draft with Cc and Bcc", !!res.gmailDraftId);
  const refused = await fetch(`${BASE}/api/v1/mailboxes/${MB}/compose/send`, { method: "POST", headers: { cookie, "content-type": "application/json", origin: BASE }, body: JSON.stringify({ to: ["lena@initech.example"], cc: ["nope"], subject: "x", body: "y" }) });
  check("Compose send refuses a bad Cc before anything goes", refused.status === 400);
}

console.log("\n# actions go through the inbox's own routes");
const victor = byFixture("t03");
if (victor) {
  await api<InboxRow>("POST", `/mailboxes/${MB}/threads/${encodeURIComponent(victor.threadId)}/actions`, { action: "done" });
  let after = await api<NextResponse>("GET", `/mailboxes/${MB}/next`);
  check("Done takes a card out", !after.cards.some((c) => c.threadId === victor.threadId));
  await api<InboxRow>("POST", `/mailboxes/${MB}/threads/${encodeURIComponent(victor.threadId)}/actions`, { action: "undo" });
  after = await api<NextResponse>("GET", `/mailboxes/${MB}/next`);
  check("Undo puts it back", after.cards.some((c) => c.threadId === victor.threadId));
}
const elena = byFixture("t05");
if (elena) {
  await api<InboxRow>("POST", `/mailboxes/${MB}/threads/${encodeURIComponent(elena.threadId)}/actions`, { action: "snooze", until: new Date(Date.now() + 86400_000).toISOString() });
  const after = await api<NextResponse>("GET", `/mailboxes/${MB}/next`);
  check("Snooze takes a card out", !after.cards.some((c) => c.threadId === elena.threadId));
}
if (sender) {
  await api<InboxRow>("POST", `/mailboxes/${MB}/threads/${encodeURIComponent(sender.threadId)}/actions`, { action: "screen_out" });
  const after = await api<NextResponse>("GET", `/mailboxes/${MB}/next`);
  check("Screen out takes a new sender out", !after.cards.some((c) => c.threadId === sender.threadId));
}
const all = await api<NextResponse>("GET", "/next/all");
check("All inboxes lists only live mailboxes", all.cards.length === 0 && all.mailboxes.length === 0);

console.log(`\n${count - failures}/${count} passed`);
if (failures) process.exit(1);
export type { NextCard };

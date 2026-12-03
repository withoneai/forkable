// Pure tests for the first run (docs/ONBOARDING.md): the stored state and its closed keys, the
// checklist, which tip shows on a card, and the goals and VIPs proposed from a person's own mail.
// No database, no network, no keys. Run: pnpm test   (or: pnpm exec tsx scripts/test-onboarding.ts)
import { applyOnboardingChange, onboardingView, parseOnboardingChange, proposeGoals, proposeVips, tipFor, VIPS_SHOWN, type OnboardingState, type TipCard } from "../src/index.js";
import { fixtures } from "../src/index.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

let failures = 0;
let count = 0;
function check(name: string, ok: boolean, detail?: string) {
  count++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}
const section = (title: string) => console.log(`\n# ${title}`);

section("The request body is one closed shape");
{
  check("a known lesson", JSON.stringify(parseOnboardingChange({ learned: "pick" })) === '{"learned":"pick"}');
  check("an unknown lesson is refused", parseOnboardingChange({ learned: "anything" }) === null);
  check("an unknown item is refused", parseOnboardingChange({ done: "send" }) === null, "sending is never a checklist item");
  check("the goal item is never marked by hand", parseOnboardingChange({ done: "goal" }) === null);
  check("two keys at once are refused", parseOnboardingChange({ learned: "pick", done: "ask" }) === null);
  check("tipsOff must be a boolean", parseOnboardingChange({ tipsOff: "yes" }) === null && !!parseOnboardingChange({ tipsOff: false }));
  check("not an object", parseOnboardingChange("pick") === null && parseOnboardingChange(null) === null);
}

section("A mark is written once");
{
  const t1 = new Date("2026-12-01T10:00:00Z");
  const t2 = new Date("2026-12-01T11:00:00Z");
  const a = applyOnboardingChange({}, { learned: "pick" }, t1);
  const b = applyOnboardingChange(a, { learned: "pick" }, t2);
  check("the first time wins", b.learned?.pick === t1.toISOString());
  check("learning pick ticks the Next item", b.done?.next === t1.toISOString());
  const h = applyOnboardingChange(b, { learned: "handoff" }, t2);
  check("learning hand off ticks the hand-off item", h.done?.handoff === t2.toISOString());
  const two = applyOnboardingChange(h, { learned: "twoKey" }, t2);
  check("the send lesson ticks no item", Object.keys(two.done ?? {}).sort().join(",") === "handoff,next");
  const off = applyOnboardingChange(two, { tipsOff: true }, t1);
  const offAgain = applyOnboardingChange(off, { tipsOff: true }, t2);
  check("tips off keeps its first time", offAgain.tipsOff === t1.toISOString());
  check("tips back on clears it", applyOnboardingChange(offAgain, { tipsOff: false }).tipsOff === null);
  check("null state is fine", !!applyOnboardingChange(null, { done: "ask" }).done?.ask);
}

section("The checklist");
{
  const empty = onboardingView({});
  check("five items, none done", empty.checklist.total === 5 && empty.checklist.done === 0);
  check("in order", empty.checklist.items.map((i) => i.key).join(",") === "next,handoff,goal,ask,brief");
  const goal = onboardingView(applyOnboardingChange({}, { done: "goal" }));
  check("the goal item is stored (the server marks it when the person sets one)", goal.checklist.done === 1 && goal.checklist.items[2]!.done);
  const all: OnboardingState = { learned: { pick: "x", handoff: "x" }, done: { next: "x", handoff: "x", ask: "x", brief: "x" } };
  check("not complete without a goal of their own", !onboardingView(all).checklist.complete);
  check("complete with one", onboardingView({ ...all, done: { ...all.done, goal: "x" } }).checklist.complete);
  check("hidden is read", onboardingView({ checklistHidden: "x" }).checklist.hidden);
  check("send learned on the sample only", onboardingView({ learned: { twoKey: "x" } }).twoKeyOnSampleOnly);
  check("and not after a real send", !onboardingView({ learned: { twoKey: "x", liveSend: "x" } }).twoKeyOnSampleOnly);
}

section("One tip at a time");
{
  const card = (o: Partial<TipCard> = {}): TipCard => ({ pickIsSend: false, armedSend: false, canHandOff: true, live: false, handled: 0, ...o });
  const v = (learned: string[], extra: { twoKeyOnSampleOnly?: boolean; tipsOff?: boolean } = {}) =>
    ({ learned: learned as never, twoKeyOnSampleOnly: extra.twoKeyOnSampleOnly ?? false, tipsOff: extra.tipsOff ?? false });
  check("first card, pick is Done: the pick tip", tipFor(card(), v([])) === "pick");
  check("first card, pick is a send: read it first", tipFor(card({ pickIsSend: true }), v([])) === "pickSend");
  check("armed: the send tip comes first", tipFor(card({ pickIsSend: true, armedSend: true }), v([])) === "armed");
  check("send learned: armed shows nothing", tipFor(card({ armedSend: true }), v(["twoKey", "pick"])) === null);
  check("learned on the sample, armed on a real account: once more", tipFor(card({ armedSend: true, live: true }), v(["twoKey", "pick"], { twoKeyOnSampleOnly: true })) === "armedLive");
  check("learned on the sample, armed on the sample: nothing", tipFor(card({ armedSend: true, live: false }), v(["twoKey", "pick"], { twoKeyOnSampleOnly: true })) === null);
  check("hand off waits for two answered cards", tipFor(card({ handled: 1 }), v(["pick", "twoKey"])) === null);
  check("then shows on a card that can be handed off", tipFor(card({ handled: 2 }), v(["pick", "twoKey"])) === "handoff");
  check("never on a card that cannot", tipFor(card({ handled: 5, canHandOff: false }), v(["pick", "twoKey"])) === null);
  check("tips off: nothing, even armed", tipFor(card({ armedSend: true }), v([], { tipsOff: true })) === null);
  check("no card: nothing", tipFor(null, v([])) === null);
  check("all learned: nothing", tipFor(card({ handled: 9, pickIsSend: true, armedSend: true }), v(["pick", "twoKey", "liveSend", "handoff", "withRemail"])) === null);
}

section("Goals from the person's own mail");
{
  const mk = (subject: string, snippet = "") => ({ subject, snippet });
  check("no mail, nothing offered", proposeGoals([]).length === 0);
  const two = proposeGoals([mk("Term sheet redlines"), mk("Intro to a lead investor")]);
  check("two matches is not enough", two.length === 0);
  const three = proposeGoals([mk("Term sheet redlines"), mk("Intro to a lead investor"), mk("Data room access"), mk("Lunch?")]);
  check("three matches offers it", three.length === 1 && three[0]!.title === "Close the round", three.map((g) => g.title).join(","));
  check("the why line counts synced emails", three[0]!.why === "Found in 3 synced emails");
  check("whole words only: 'safe' is not 'safety'", proposeGoals([mk("Safety review"), mk("safety"), mk("Safety first")]).length === 0);
  check("snippets count too", proposeGoals([mk("Hi", "the candidate is great"), mk("Re: interview"), mk("onsite Thursday")]).some((g) => g.title === "Hire"));
  const many = proposeGoals([
    ...Array.from({ length: 6 }, (_, i) => mk(`Pilot ${i} renewal`)),
    ...Array.from({ length: 4 }, (_, i) => mk(`Interview ${i}`)),
    ...Array.from({ length: 3 }, (_, i) => mk(`Launch post ${i}`)),
    ...Array.from({ length: 5 }, (_, i) => mk(`Flight ${i} itinerary`)),
    ...Array.from({ length: 3 }, (_, i) => mk(`NDA ${i}`)),
  ]);
  check("most matches first", many[0]!.title === "Customers and pilots" && many[1]!.title === "Travel and events", many.map((g) => `${g.title} ${g.matches}`).join(", "));
  check("at most four", many.length === 4);
  check("nothing offered that fits everyone", !many.some((g) => /waiting on me|money or a signature/i.test(g.title)));

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const inbox = fixtures.loadInbox(root);
  const sample = proposeGoals(inbox.threads.map((t) => ({ subject: t.subject, snippet: t.messages.at(-1)?.body.slice(0, 200) ?? "" })));
  check("the Acme sample finds the round and hiring", sample.some((g) => g.title === "Close the round") && sample.some((g) => g.title === "Hire"), sample.map((g) => `${g.title} ${g.matches}`).join(", "));
}

section("VIPs from sent mail");
{
  const s = (email: string, sentCount: number) => ({ name: email.split("@")[0]!, email, reason: "", sentCount });
  const out = proposeVips([s("priya@acme.com", 9), s("dana@acme.com", 20), s("noreply@stripe.com", 30), s("team@acme.com", 12), s("riley@acme.com", 6), s("list@googlegroups.com", 8), s("Dana.Reyes@Personal.example", 7)], ["dana@acme.com", "dana.reyes@personal.example"]);
  check("own addresses left out, any case", !out.some((v) => /dana/i.test(v.email)), out.map((v) => v.email).join(","));
  check("robots, shared inboxes and lists left out", out.map((v) => v.email).join(",") === "priya@acme.com,riley@acme.com");
  check("at most eight", proposeVips(Array.from({ length: 20 }, (_, i) => s(`p${i}@x.com`, i)), []).length === VIPS_SHOWN);
  check("most written-to first", proposeVips([s("a@x.com", 1), s("b@x.com", 5)], [])[0]!.email === "b@x.com");
}

console.log(`\n${count - failures}/${count} passed`);
if (failures) process.exit(1);

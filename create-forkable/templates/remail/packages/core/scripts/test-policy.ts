// Policy unit tests: every new rule and every guard, as a table of cases run
// through compileInbox + decide. No database, no network, no keys.
// Run: pnpm test   (or: pnpm exec tsx scripts/test-policy.ts)
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NEVER_FILED, NEVER_FILED_ITEMS, NEVER_FILED_VIP, compileInbox, decide, fixtures, moneyIsOpen, moneyStillOpen, DEFAULT_THRESHOLDS, type DecideInput, type Decision, type Facts, type GoalRow, type JevAnswers, type ThreadFlags, type Thresholds, type VipRow, type Lane } from "../src/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const md = readFileSync(path.join(ROOT, "INBOX.md"), "utf8");
const policy = compileInbox(md);

let failures = 0;
let count = 0;
function check(name: string, ok: boolean, detail?: string) {
  count++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

// ---- building blocks: one person at Acme, three goals, the usual VIPs ----------------

const goals: GoalRow[] = [
  { id: "g1", mailboxId: "mb", title: "Close the seed round", shortTitle: null, detail: "", weight: 9, paused: false, position: 0, createdAt: new Date() },
  { id: "g2", mailboxId: "mb", title: "Hire 2 senior engineers", shortTitle: null, detail: "", weight: 7, paused: false, position: 1, createdAt: new Date() },
];
const vips: VipRow[] = [
  { id: "v1", mailboxId: "mb", name: "Priya Nair", matchKind: "address", match: "priya@northwind.vc", tier: "inner", rules: {}, createdAt: new Date() },
  { id: "v2", mailboxId: "mb", name: "Acme team", matchKind: "domain", match: "acme.com", tier: "team", rules: {}, createdAt: new Date() },
];
const FACTS: Facts = {
  vipId: null, vipTier: null, team: false, firstTimeSender: false, fromMe: false, meSentLast: false, hasListUnsubscribe: false,
  isReply: false, calendarInvite: false, messageCount: 1, meetingSoon: false, inviteOnCalendar: false,
};
const choice = <T extends string>(c: T, conf = 0.95) => ({ choice: c, confidence: conf, probabilities: { [c]: conf } as Record<string, number> });
/** A person who wrote something that needs nothing: the quiet baseline every filing case starts from. */
const QUIET: JevAnswers = {
  screen: { agentAddressed: 0.02, override: 0.02, actionRequest: 0.02, hidden: null, inviteSpam: null },
  kind: choice("person"),
  goal: { choice: "none", confidence: 0.9, probabilities: { none: 0.9 } },
  needsReply: 0.04,
  ball: choice("nobody"),
  urgency: { score: 0, confidence: 0.9 },
  vipByDescription: {},
  commitment: 0.05,
  automated: 0.04,
  moneyOrSignature: 0.03,
  threadState: choice("open_question"),
  model: "jev-test",
  inputTokens: 0,
};
const NEWSLETTER: Partial<JevAnswers> = { kind: choice("newsletter"), automated: 0.97, threadState: choice("resolved_fyi") };
const RECEIPT: Partial<JevAnswers> = { kind: choice("receipt"), automated: 0.96, threadState: choice("resolved_fyi") };
const THANKS: Partial<JevAnswers> = { threadState: choice("closed_thanks") };
const FYI: Partial<JevAnswers> = { threadState: choice("resolved_fyi") };
const PITCH: Partial<JevAnswers> = { kind: choice("cold_pitch", 0.92), needsReply: 0.75, ball: choice("me") };
const ASKING: Partial<JevAnswers> = { needsReply: 0.93, ball: choice("me") };
/** A reply that may or may not be owed: 0.55 against the 0.6 line, inside the 0.15 band. */
const NEAR_REPLY: Partial<JevAnswers> = { needsReply: 0.55, ball: choice("me") };
/** A goal that may or may not be moved: 0.56 against the 0.5 line. */
const NEAR_GOAL: Partial<JevAnswers> = { goal: { choice: "g1", confidence: 0.8, probabilities: { g1: 0.56, none: 0.44 } } };

interface Case {
  name: string;
  answers?: Partial<JevAnswers>;
  facts?: Partial<Facts>;
  flags?: ThreadFlags;
  senderLane?: Lane | null;
  senderNeverFile?: boolean;
  senderStatus?: DecideInput["senderStatus"];
  thresholds?: Partial<Thresholds>;
  policy?: ReturnType<typeof compileInbox>;
  vips?: VipRow[];
  /** What must hold. `filed` is the auto-file reason, or null for "never a candidate". */
  /** `checkReason: null` means there must be no reason at all. */
  expect: { filed?: string | null; lane?: Lane; money?: boolean; moneyOpen?: boolean; check?: boolean; checkReason?: RegExp | null; minPriority?: number; maxPriority?: number; priority?: number; rule?: RegExp; needsReply?: boolean; draft?: boolean; promised?: boolean };
}

function run(c: Case): Decision {
  return decide(c.policy ?? policy, {
    facts: { ...FACTS, ...c.facts },
    answers: { ...QUIET, ...c.answers },
    goals,
    vips,
    senderStatus: c.senderStatus ?? "let_in",
    thresholds: { ...DEFAULT_THRESHOLDS, ...c.thresholds },
    judgedBy: "jev",
    flags: c.flags,
    senderLane: c.senderLane,
    senderNeverFile: c.senderNeverFile,
  });
}

const VIP: Partial<Facts> = { vipId: "v1", vipTier: "inner" };
const TEAM: Partial<Facts> = { vipId: "v2", vipTier: "team", team: true };
const STRANGER: Partial<Facts> = { firstTimeSender: true };

const cases: Case[] = [
  // ---- the filing rules, one each ---------------------------------------------------
  { name: "rule: automated mail that is not about money is filed", answers: NEWSLETTER, expect: { filed: "Automated mail, not about money", lane: "other" } },
  { name: "rule: a thread that closed with a thank you is filed", answers: THANKS, expect: { filed: "The thread closed with a thank you" } },
  { name: "rule: a resolved thread that needs no reply is filed", answers: FYI, expect: { filed: "Resolved, and nothing is needed from you" } },
  { name: "rule: a cold pitch at 0.92 from a stranger is filed, even though it asks for a reply", answers: PITCH, facts: STRANGER, senderStatus: "unknown", expect: { filed: "A cold pitch from someone you never wrote to or met", lane: "screener", needsReply: false, draft: false } },
  { name: "rule: a cold pitch at 0.85 from a known sender is filed when nothing is owed", answers: { kind: choice("cold_pitch", 0.85) }, expect: { filed: "A cold pitch" } },
  { name: "rule: a cold pitch at 0.7 from a known sender is under the 0.8 line", answers: { kind: choice("cold_pitch", 0.7) }, expect: { filed: null } },
  { name: "rule: a cold pitch at 0.65 from a stranger clears the 0.5 line", answers: { ...PITCH, kind: choice("cold_pitch", 0.65) }, facts: STRANGER, senderStatus: "unknown", expect: { filed: "A cold pitch from someone you never wrote to or met" } },
  { name: "rule: an invitation already on the calendar is filed", answers: { kind: choice("calendar"), automated: 0.9 }, facts: { calendarInvite: true, inviteOnCalendar: true }, expect: { filed: "A calendar invitation that is already on your calendar" } },
  { name: "rule: an open question from a person matches nothing", answers: {}, expect: { filed: null } },
  { name: "rule: a resolved FYI that still needs a reply is not filed", answers: { ...FYI, needsReply: 0.8, ball: choice("nobody") }, expect: { filed: null } },
  { name: "rule: nothing is filed on answers that were never asked", answers: { automated: null, threadState: null }, expect: { filed: null } },

  // ---- the guards, one each: every one starts from a case that would be filed ----------
  { name: "guard: money beats automated (an invoice still to pay, from a newsletter-like sender)", answers: { ...RECEIPT, threadState: choice("open_question"), moneyOrSignature: 0.94 }, facts: { hasListUnsubscribe: true }, expect: { filed: null, money: true, lane: "other", priority: 60, rule: /never filed for you, priority at least 60/ } },
  { name: "guard: money beats a thank you", answers: { ...THANKS, moneyOrSignature: 0.8 }, expect: { filed: null, money: true, minPriority: 60 } },
  { name: "guard: a pinned cold pitch is never filed", answers: PITCH, facts: STRANGER, senderStatus: "unknown", flags: { pinned: true }, expect: { filed: null } },
  { name: "guard: a pinned newsletter is never filed", answers: NEWSLETTER, flags: { pinned: true }, expect: { filed: null } },
  { name: "guard: a Check row is never filed (goal near its line)", answers: { ...FYI, goal: { choice: "g1", confidence: 0.8, probabilities: { g1: 0.56, none: 0.44 } } }, expect: { filed: null, check: true } },
  { name: "guard: a reply is owed with the ball on me", answers: { ...FYI, ...ASKING }, expect: { filed: null, needsReply: true } },
  { name: "guard: the ball is with me, even when no reply is needed", answers: { ...NEWSLETTER, ball: choice("me", 0.5) }, expect: { filed: null } },
  { name: "guard: a team FYI always gets an outcome from a person", answers: FYI, facts: TEAM, expect: { filed: null, lane: "vip" } },
  { name: "guard: a team thank you is kept too", answers: THANKS, facts: TEAM, expect: { filed: null } },
  { name: "guard: a quarantined message stays visible", answers: { ...NEWSLETTER, screen: { ...QUIET.screen, override: 0.93 } }, expect: { filed: null, lane: "other", check: true, priority: 0 } },
  { name: "guard: a stripped message is not filed either", answers: { ...NEWSLETTER, screen: { ...QUIET.screen, actionRequest: 0.4 } }, expect: { filed: null } },
  { name: "guard: they owe the next move", answers: { ...FYI, ball: choice("them") }, expect: { filed: null } },
  { name: "guard: an invitation you have not answered is not filed as automated mail", answers: { kind: choice("calendar"), automated: 0.95 }, facts: { calendarInvite: true, inviteOnCalendar: false }, expect: { filed: null } },
  { name: "guard: urgent today is never filed", answers: { ...NEWSLETTER, kind: choice("notification"), urgency: { score: 2, confidence: 0.8 } }, expect: { filed: null } },
  { name: "guard: a thread you reopened is never filed again", answers: NEWSLETTER, flags: { keepOpen: true }, expect: { filed: null } },
  { name: "guard: a thread you moved is never filed", answers: NEWSLETTER, flags: { manualLane: "goals" }, expect: { filed: null, lane: "goals" } },
  { name: "guard: you wrote last, so the follow-up timer owns it", answers: THANKS, facts: { meSentLast: true }, expect: { filed: null, needsReply: false, draft: false, rule: /you wrote last/ } },
  { name: "guard: the pitch exception is for strangers only (known sender, ball on me)", answers: { ...PITCH, needsReply: 0.2 }, expect: { filed: null } },
  { name: "guard: a VIP's cold-pitch-looking mail is not a cold pitch to file", answers: { kind: choice("cold_pitch", 0.9) }, facts: VIP, expect: { filed: null, lane: "vip" } },
  { name: "guard: a VIP writing for the first time (matched by description, or a VIP on the thread) is not a stranger's pitch to file", answers: PITCH, facts: { ...VIP, firstTimeSender: true }, senderStatus: "unknown", expect: { filed: null } },
  { name: "guard: the same at 0.65, over the stranger line and under the 0.8 one", answers: { ...PITCH, kind: choice("cold_pitch", 0.65) }, facts: { ...VIP, firstTimeSender: true }, senderStatus: "unknown", expect: { filed: null } },
  { name: "a VIP's one-line thank you is filed: being a VIP is not a guard", answers: THANKS, facts: VIP, expect: { filed: "The thread closed with a thank you", lane: "vip" } },

  // ---- shaky judgments become Check rows, not filings ------------------------------------
  { name: "check band: a closer at 0.5 confidence gets Check instead of being filed", answers: { threadState: choice("closed_thanks", 0.5) }, expect: { filed: null, check: true, checkReason: /"closed with a thank you" at 50% confidence, under the 60% line, so Remail left it for you instead of filing it/ } },
  { name: "check band: automated at 0.58 is inside the band", answers: { ...NEWSLETTER, automated: 0.58 }, expect: { filed: null, check: true, checkReason: /automated at 58%, close to the 50% line/ } },
  { name: "check band: automated at 0.7 is clear of it", answers: { ...NEWSLETTER, automated: 0.7 }, expect: { filed: "Automated mail, not about money", check: false } },
  { name: "check band: a stranger's pitch at 0.52 gets Check, not a filing", answers: { ...PITCH, kind: choice("cold_pitch", 0.52) }, facts: STRANGER, senderStatus: "unknown", expect: { filed: null, check: true, checkReason: /cold pitch at 52% confidence/ } },
  { name: "check band: money at 0.42 is not flagged but asks you to confirm, and blocks filing", answers: { ...NEWSLETTER, moneyOrSignature: 0.42 }, expect: { filed: null, money: false, check: true, checkReason: /money or a signature at 42%, close to the 50% line/ } },
  { name: "check band: money at 0.6 is flagged and asks you to confirm", answers: { ...RECEIPT, moneyOrSignature: 0.6 }, expect: { filed: null, money: true, check: true } },

  // ---- money: floor, boost, penalty ------------------------------------------------------
  { name: "money: a receipt with no money keeps its penalty and is filed", answers: RECEIPT, expect: { filed: "Automated mail, not about money", money: false, priority: 0 } },
  { name: "money: a signature request in Reply is lifted to the floor", answers: { ...ASKING, moneyOrSignature: 0.96, urgency: { score: 1, confidence: 0.7 } }, expect: { lane: "reply", money: true, priority: 60 } },
  // A receipt for something already paid is not money at risk: flagged, never filed, but not lifted.
  { name: "money: a paid receipt (automated, resolved) keeps the flag and the never-file guard, with no floor and no boost", answers: { ...RECEIPT, moneyOrSignature: 0.95 }, expect: { filed: null, money: true, priority: 0, rule: /never filed for you; a receipt for something already settled, so no priority floor/ } },
  { name: "money: an automated invoice that still asks for something keeps the floor", answers: { kind: choice("receipt"), automated: 0.96, moneyOrSignature: 0.95, threadState: choice("open_question") }, expect: { filed: null, money: true, priority: 60, rule: /priority at least 60/ } },
  { name: "money: a person saying it is settled is not a paid receipt and keeps the floor", answers: { ...FYI, moneyOrSignature: 0.9 }, expect: { filed: null, money: true, priority: 60 } },
  { name: "money: with no automated answer (an older judgment) the floor stays", answers: { kind: choice("receipt"), automated: null, moneyOrSignature: 0.95, threadState: choice("resolved_fyi") }, expect: { money: true, priority: 60 } },
  { name: "money: automated just under its line is not a paid receipt", answers: { ...RECEIPT, automated: 0.49, moneyOrSignature: 0.95 }, expect: { money: true, priority: 60 } },
  { name: "money: a cold pitch that names a price gets no floor, and is not filed", answers: { ...PITCH, moneyOrSignature: 0.8 }, facts: STRANGER, senderStatus: "unknown", expect: { filed: null, money: true, maxPriority: 59 } },
  { name: "money: the line can be moved in settings", answers: { ...RECEIPT, moneyOrSignature: 0.6 }, thresholds: { moneyOrSignature: 0.8 }, expect: { money: false } },

  // ---- sticky moves and sender overrides ---------------------------------------------------
  { name: "manual lane: the lane the user chose wins over the rules", answers: ASKING, flags: { manualLane: "other" }, expect: { lane: "other", rule: /^other: you moved it here/, needsReply: true } },
  { name: "manual lane: it holds for a VIP's mail too", answers: ASKING, facts: VIP, flags: { manualLane: "reply" }, expect: { lane: "reply" } },
  { name: "manual lane: quarantine still wins", answers: { screen: { ...QUIET.screen, agentAddressed: 0.95 } }, flags: { manualLane: "vip" }, expect: { lane: "other", check: true, rule: /^quarantined/ } },
  { name: "manual lane: it holds for a screened-out sender", senderStatus: "screened_out", flags: { manualLane: "goals" }, expect: { lane: "goals", rule: /you moved it here/ } },
  { name: "sender override: applied before the lane rules", answers: ASKING, senderLane: "other", expect: { lane: "other", rule: /^other: you always want mail from this sender here/ } },
  { name: "never file this sender: a newsletter from them is never a candidate, and the rule says why", answers: NEWSLETTER, senderNeverFile: true, expect: { filed: null, rule: /never filed for you: you asked Remail to keep mail from this sender/ } },
  { name: "never file this sender: a thank you from them is never a candidate either", answers: THANKS, senderNeverFile: true, expect: { filed: null } },
  { name: "never file this sender: it changes nothing else about the thread", answers: ASKING, senderNeverFile: true, expect: { lane: "reply", needsReply: true } },
  { name: "without the sender rule the same newsletter is a candidate", answers: NEWSLETTER, senderNeverFile: false, expect: { filed: "Automated mail, not about money" } },
  { name: "sender override: beats the VIP rule", answers: ASKING, facts: VIP, senderLane: "other", expect: { lane: "other" } },
  { name: "sender override: the thread's own move wins over it", answers: ASKING, senderLane: "other", flags: { manualLane: "goals" }, expect: { lane: "goals" } },
  { name: "sender override: it does not stop filing", answers: NEWSLETTER, senderLane: "other", expect: { lane: "other", filed: "Automated mail, not about money" } },
  { name: "sender override: quarantine still wins", answers: { screen: { ...QUIET.screen, override: 0.9 } }, senderLane: "vip", expect: { lane: "other", check: true } },

  // ---- a move is the user's own confirmation of the lane ---------------------------------------
  // Each pair: the same answers ask for a Check when the rules chose the lane, and do not once the user moved the thread.
  { name: "move confirms: needs-reply near its line asks when the rules chose the lane", answers: NEAR_REPLY, expect: { check: true, checkReason: /needs a reply at 55%, close to the 60% line/ } },
  { name: "move confirms: the same thread, moved by hand, does not ask", answers: NEAR_REPLY, flags: { manualLane: "reply" }, expect: { lane: "reply", check: false, checkReason: null } },
  { name: "move confirms: it does not matter which lane it was moved to", answers: NEAR_REPLY, flags: { manualLane: "other" }, expect: { lane: "other", check: false, checkReason: null } },
  { name: "move confirms: a goal near its line asks when the rules chose the lane", answers: NEAR_GOAL, expect: { check: true, checkReason: /"Close the seed round" at 56%, close to the 50% line/ } },
  { name: "move confirms: moved to Goals by hand, the goal near its line does not ask", answers: NEAR_GOAL, flags: { manualLane: "goals" }, expect: { lane: "goals", check: false, checkReason: null } },
  { name: "move confirms: an unsure kind asks when the lane rests on it", answers: { ...NEWSLETTER, kind: choice("newsletter", 0.5) }, expect: { lane: "other", check: true, checkReason: /Remail was not sure about this one/ } },
  { name: "move confirms: moved by hand, the lane no longer rests on it", answers: { ...NEWSLETTER, kind: choice("newsletter", 0.5) }, flags: { manualLane: "other" }, expect: { lane: "other", check: false, checkReason: null, filed: null } },
  { name: "move confirms: money near its line does not ask on a moved thread (it is never filed anyway)", answers: { ...NEWSLETTER, moneyOrSignature: 0.42 }, flags: { manualLane: "other" }, expect: { check: false, checkReason: null, filed: null, money: false } },
  { name: "move confirms: money over its line still flags the moved thread as money", answers: { ...RECEIPT, moneyOrSignature: 0.6 }, flags: { manualLane: "reply" }, expect: { lane: "reply", check: false, money: true, filed: null } },
  { name: "move confirms: a shaky filing rule does not ask either, and still files nothing", answers: { ...NEWSLETTER, automated: 0.58 }, flags: { manualLane: "other" }, expect: { check: false, checkReason: null, filed: null } },
  { name: "move confirms: a shaky thank you does not ask either", answers: { threadState: choice("closed_thanks", 0.5) }, flags: { manualLane: "other" }, expect: { check: false, checkReason: null, filed: null } },
  { name: "move confirms: an injection signal just under quarantine still asks, without a move", answers: { ...NEAR_REPLY, screen: { ...QUIET.screen, override: 0.6 } }, expect: { check: true, checkReason: /an injection signal at 60%, just under the 70% quarantine line; needs a reply at 55%/ } },
  { name: "move confirms: and still asks on a moved thread, for that reason alone", answers: { ...NEAR_REPLY, screen: { ...QUIET.screen, override: 0.6 } }, flags: { manualLane: "reply" }, expect: { lane: "reply", check: true, checkReason: /^Borderline: an injection signal at 60%, just under the 70% quarantine line$/ } },
  { name: "move confirms: a hidden-text signal near the line asks on a moved thread too", answers: { screen: { ...QUIET.screen, hidden: 0.58 } }, flags: { manualLane: "vip" }, expect: { lane: "vip", check: true, checkReason: /^Borderline: an injection signal at 58%/ } },
  { name: "move confirms: quarantine on a moved thread keeps its Check and its reason", answers: { ...NEAR_REPLY, screen: { ...QUIET.screen, agentAddressed: 0.95 } }, flags: { manualLane: "reply" }, expect: { lane: "other", check: true, checkReason: /^Quarantined: / } },
  { name: "move confirms: handed back to the rules, the thread asks again", answers: NEAR_REPLY, flags: { manualLane: null }, expect: { check: true, checkReason: /needs a reply at 55%/ } },
  { name: "move confirms: a pin is not a move", answers: NEAR_REPLY, flags: { pinned: true }, expect: { check: true } },
  { name: "move confirms: a sender's standing lane is not this thread's move, so it still asks", answers: NEAR_REPLY, senderLane: "other", expect: { lane: "other", check: true, checkReason: /needs a reply at 55%/ } },

  // ---- money that is still open: what the chip and the brief show. The guard (money, never filed) is the same in every case. ----
  { name: "money open: an invoice a person is asking you to pay", answers: { ...ASKING, moneyOrSignature: 0.94 }, expect: { money: true, moneyOpen: true, filed: null, minPriority: 60 } },
  { name: "money open: an automated signature request nobody has signed", answers: { kind: choice("notification"), automated: 0.96, moneyOrSignature: 0.95, threadState: choice("open_question") }, expect: { money: true, moneyOpen: true, filed: null } },
  { name: "money open: an automated payment reminder", answers: { kind: choice("notification"), automated: 0.97, moneyOrSignature: 0.95, threadState: choice("open_question"), needsReply: 0.3, ball: choice("me") }, expect: { money: true, moneyOpen: true, filed: null } },
  { name: "money open: an automated paid receipt is money for the guard, and not open", answers: { ...RECEIPT, moneyOrSignature: 0.95 }, expect: { money: true, moneyOpen: false, filed: null } },
  { name: "money open: a completed-signature notice is not open", answers: { kind: choice("notification"), automated: 0.96, moneyOrSignature: 0.92, threadState: choice("resolved_fyi") }, expect: { money: true, moneyOpen: false, filed: null } },
  { name: "money open: a person's resolved FYI about a contract is not open", answers: { ...FYI, moneyOrSignature: 0.9 }, expect: { money: true, moneyOpen: false, filed: null } },
  { name: "money open: a contract thread that closed with a thank you is not open, and still never filed", answers: { ...THANKS, moneyOrSignature: 0.8 }, expect: { money: true, moneyOpen: false, filed: null } },
  { name: "money open: you wrote last and promised nothing, so nothing is owed by you", answers: { ...ASKING, moneyOrSignature: 0.94 }, facts: { meSentLast: true }, expect: { money: true, moneyOpen: false, filed: null } },
  { name: "money open: you wrote last but promised something, so it is still yours", answers: { ...ASKING, moneyOrSignature: 0.94, commitment: 0.86, threadState: choice("commitment_pending") }, facts: { meSentLast: true }, expect: { money: true, moneyOpen: true, promised: true } },
  { name: "money open: a stranger's pitch that names a price is flagged and not open", answers: { ...PITCH, moneyOrSignature: 0.8 }, facts: STRANGER, senderStatus: "unknown", expect: { money: true, moneyOpen: false, filed: null } },
  { name: "money open: a hiring plan is not money at all", answers: { ...ASKING, moneyOrSignature: 0.1 }, facts: VIP, expect: { money: false, moneyOpen: false, lane: "vip" } },
  { name: "money open: under its line it is neither", answers: { ...ASKING, moneyOrSignature: 0.42 }, expect: { money: false, moneyOpen: false } },
  { name: "money open: a quarantined payment demand is neither", answers: { ...ASKING, moneyOrSignature: 0.95, screen: { ...QUIET.screen, override: 0.93 } }, expect: { money: false, moneyOpen: false, lane: "other" } },
  { name: "money open: mail from a screened-out sender is neither", answers: { ...ASKING, moneyOrSignature: 0.95 }, senderStatus: "screened_out", expect: { money: false, moneyOpen: false } },
  { name: "money open: a thread you moved keeps the answer", answers: { ...ASKING, moneyOrSignature: 0.94 }, flags: { manualLane: "other" }, expect: { money: true, moneyOpen: true, lane: "other" } },
  { name: "money open: an older judgment that never asked says nothing", answers: { ...ASKING, moneyOrSignature: null }, expect: { money: false, moneyOpen: false } },

  // ---- the promise on the Filed screen (NEVER_FILED): one case a clause, each starting from mail that would be filed ----
  { name: "never filed: money, a signature or a legal deadline", answers: { ...NEWSLETTER, kind: choice("receipt"), threadState: choice("open_question"), moneyOrSignature: 0.9 }, expect: { filed: null, money: true } },
  { name: "never filed: a reply is owed", answers: { ...FYI, ...ASKING }, expect: { filed: null } },
  { name: "never filed: the next move is theirs", answers: { ...THANKS, ball: choice("them") }, expect: { filed: null } },
  { name: "never filed: you wrote last", answers: FYI, facts: { meSentLast: true }, expect: { filed: null } },
  { name: "never filed: urgent today or sooner", answers: { ...FYI, urgency: { score: 2, confidence: 0.9 } }, expect: { filed: null } },
  { name: "never filed: an invitation you have not answered", answers: { kind: choice("calendar"), automated: 0.95 }, facts: { calendarInvite: true, inviteOnCalendar: false }, expect: { filed: null } },
  { name: "never filed: mail from your team", answers: THANKS, facts: TEAM, expect: { filed: null } },
  { name: "never filed: a sender you told Remail never to file", answers: THANKS, senderNeverFile: true, expect: { filed: null } },
  { name: "never filed: a thread you pinned", answers: THANKS, flags: { pinned: true }, expect: { filed: null } },
  { name: "never filed: a thread you moved", answers: THANKS, flags: { manualLane: "other" }, expect: { filed: null } },
  { name: "never filed: a thread you reopened", answers: THANKS, flags: { keepOpen: true }, expect: { filed: null } },
  { name: "never filed: a thread Remail is not sure about", answers: { threadState: choice("resolved_fyi", 0.5) }, expect: { filed: null, check: true } },
  { name: "never filed: quarantined mail", answers: { ...NEWSLETTER, screen: { ...QUIET.screen, agentAddressed: 0.9 } }, expect: { filed: null } },
  { name: "never filed: stripped mail", answers: { ...NEWSLETTER, screen: { ...QUIET.screen, actionRequest: 0.4 } }, expect: { filed: null } },
  // VIP mail has no guard of its own: filed like anyone's once nothing is owed, kept by the guards above otherwise.
  { name: "VIP mail: a VIP's resolved FYI is filed", answers: FYI, facts: VIP, expect: { filed: "Resolved, and nothing is needed from you", lane: "vip" } },
  { name: "VIP mail: a VIP's closing thank you is filed", answers: THANKS, facts: VIP, expect: { filed: "The thread closed with a thank you", lane: "vip" } },
  { name: "VIP mail: a VIP's automated newsletter is filed", answers: NEWSLETTER, facts: VIP, expect: { filed: "Automated mail, not about money" } },
  { name: "VIP mail: a VIP's question is never filed", answers: ASKING, facts: VIP, expect: { filed: null, lane: "vip", needsReply: true } },
  { name: "VIP mail: a VIP's FYI is never filed while the next move is theirs", answers: { ...FYI, ball: choice("them") }, facts: VIP, expect: { filed: null } },
  { name: "VIP mail: a VIP's FYI about money is never filed", answers: { ...FYI, moneyOrSignature: 0.9 }, facts: VIP, expect: { filed: null, money: true } },
  { name: "VIP mail: a VIP on your team is never filed", answers: THANKS, facts: TEAM, expect: { filed: null } },

  // ---- commitments ---------------------------------------------------------------------------
  { name: "promise: commitment at 0.86 on an open thread", answers: { ...ASKING, commitment: 0.86, threadState: choice("commitment_pending") }, expect: { promised: true } },
  { name: "promise: 0.55 is under the 0.6 line", answers: { ...ASKING, commitment: 0.55 }, expect: { promised: false } },
  { name: "promise: a later message that closes the thread ends it", answers: { ...THANKS, commitment: 0.9 }, expect: { promised: false } },
];

for (const c of cases) {
  const d = run(c);
  const e = c.expect;
  const problems: string[] = [];
  if (e.filed !== undefined && (d.autoFile?.reason ?? null) !== e.filed) problems.push(`autoFile ${JSON.stringify(d.autoFile?.reason ?? null)}`);
  if (e.lane !== undefined && d.lane !== e.lane) problems.push(`lane ${d.lane}`);
  if (e.money !== undefined && d.money !== e.money) problems.push(`money ${d.money}`);
  if (e.moneyOpen !== undefined && d.moneyOpen !== e.moneyOpen) problems.push(`moneyOpen ${d.moneyOpen}`);
  if (e.check !== undefined && d.check !== e.check) problems.push(`check ${d.check} (${d.checkReason})`);
  if (e.checkReason && !e.checkReason.test(d.checkReason ?? "")) problems.push(`checkReason "${d.checkReason}"`);
  if (e.checkReason === null && d.checkReason !== null) problems.push(`checkReason "${d.checkReason}"`);
  if (e.priority !== undefined && d.priority !== e.priority) problems.push(`priority ${d.priority}`);
  if (e.minPriority !== undefined && d.priority < e.minPriority) problems.push(`priority ${d.priority}`);
  if (e.maxPriority !== undefined && d.priority > e.maxPriority) problems.push(`priority ${d.priority}`);
  if (e.rule && !e.rule.test(d.rule)) problems.push(`rule "${d.rule}"`);
  if (e.needsReply !== undefined && d.needsReply !== e.needsReply) problems.push(`needsReply ${d.needsReply}`);
  if (e.draft !== undefined && d.draft !== e.draft) problems.push(`draft ${d.draft}`);
  if (e.promised !== undefined && d.promised !== e.promised) problems.push(`promised ${d.promised}`);
  check(c.name, problems.length === 0, problems.join("; ") || undefined);
}

// ---- INBOX.md: the Filing section compiles, bullets switch rules, guards cannot be switched off -----

check("INBOX.md compiles every filing rule", policy.filing.coldPitch === 0.8 && policy.filing.coldPitchUnknown === 0.5 && policy.filing.automated && policy.filing.closedThanks && policy.filing.resolvedFyi && policy.filing.inviteOnCalendar, JSON.stringify(policy.filing));
const without = (line: string) => compileInbox(md.replace(`${line}\n`, ""));
check("deleting the automated bullet turns that rule off", run({ name: "", answers: { ...NEWSLETTER, threadState: choice("open_question") }, policy: without("- file automated mail that is not about money"), expect: {} }).autoFile === null);
check("deleting the thank you bullet turns that rule off", run({ name: "", answers: THANKS, policy: without("- file a thread that closed with a thank you"), expect: {} }).autoFile === null);
check("deleting a guard bullet does not switch the guard off", run({ name: "", answers: { ...RECEIPT, moneyOrSignature: 0.94 }, policy: without("- never file money, a signature or a legal deadline"), expect: {} }).autoFile === null);
check("deleting the pinned guard bullet does not unpin anything", run({ name: "", answers: NEWSLETTER, flags: { pinned: true }, policy: without("- never file a pinned thread"), expect: {} }).autoFile === null);
{
  const moved = compileInbox(md.replace("- file a cold pitch when Jev is at least 0.8 sure", "- file a cold pitch when Jev is at least 0.95 sure"));
  check("the cold pitch line is read from the file", moved.filing.coldPitch === 0.95 && run({ name: "", answers: { kind: choice("cold_pitch", 0.9) }, policy: moved, expect: {} }).autoFile === null);
}
const throws = (text: string): string => {
  try {
    compileInbox(text);
    return "";
  } catch (e) {
    return (e as Error).message;
  }
};
check("an unknown filing bullet is a compile error with its line", /INBOX\.md line \d+: cannot read "file everything on Fridays"/.test(throws(md.replace("- file a thread that closed with a thank you", "- file everything on Fridays"))));
check("an unknown never-file bullet is a compile error", /cannot read "never file on a full moon"/.test(throws(md.replace("- never file a pinned thread", "- never file on a full moon"))));
check("a bullet that is neither is a compile error", /cannot read "archive the lot"/.test(throws(md.replace("- never file a pinned thread", "- archive the lot"))));
{
  const noFiling = compileInbox(md.replace(/## Filing[\s\S]*?## The Check badge/, "## The Check badge"));
  check("without a Filing section nothing is ever a candidate", run({ name: "", answers: NEWSLETTER, policy: noFiling, expect: {} }).autoFile === null && run({ name: "", answers: THANKS, policy: noFiling, expect: {} }).autoFile === null);
}
{
  const noBullet = compileInbox(md.replace("- a paid receipt gets no floor\n", ""));
  const paid = { ...RECEIPT, moneyOrSignature: 0.95 };
  check("the paid receipt rule is a bullet in INBOX.md: without it the floor is back", policy.money.paidReceiptFloor === false && noBullet.money.paidReceiptFloor === true && run({ name: "", answers: paid, policy: noBullet, expect: {} }).priority === 60 && run({ name: "", answers: paid, policy: noBullet, expect: {} }).autoFile === null);
}
check("the moved-thread bullet in the Check section compiles, and deleting it changes nothing: a move confirms the lane in code", run({ name: "", answers: NEAR_REPLY, flags: { manualLane: "reply" }, policy: without("- never show it for the lane of a thread I moved: my move is the confirmation"), expect: {} }).check === false && md.includes("- never show it for the lane of a thread I moved"));
{
  // The row's answer: the decision's, and not done, and not closed by the thread's own receipt or signed notice.
  const open = { moneyOpen: true, done: false, matterClose: null, matterHold: null };
  check("money stays open on an open thread nothing has closed", moneyStillOpen(open) === true && moneyStillOpen({ ...open, moneyOpen: false }) === false);
  check("a done thread shows no open money", moneyStillOpen({ ...open, done: true }) === false);
  check("a thread its own receipt or signed notice closed shows none, filed yet or not", moneyStillOpen({ ...open, matterClose: 'Paid: the payment receipt for this arrived ("Payment received for invoice 10482")' }) === false && moneyStillOpen({ ...open, matterClose: "Signed: the completed notice for this document arrived", matterHold: "a reply is owed on it" }) === false);
  check("a receipt from a different sender is not proof: the money stays open", moneyStillOpen({ ...open, matterClose: "Paid: the payment receipt for this arrived", matterHold: "the receipt came from a different sender than this thread" }) === true && moneyStillOpen({ ...open, matterClose: "Signed: the completed notice for this document arrived", matterHold: "the notice came from a different sender than this thread" }) === true);
  check("the pure rule: settled, or yours to wait on, is not open", moneyIsOpen({ money: true, threadPhase: "open_question", meSentLast: false, promised: false }) && !moneyIsOpen({ money: true, threadPhase: "resolved_fyi", meSentLast: false, promised: false }) && !moneyIsOpen({ money: true, threadPhase: "closed_thanks", meSentLast: false, promised: false }) && !moneyIsOpen({ money: true, threadPhase: null, meSentLast: true, promised: false }) && moneyIsOpen({ money: true, threadPhase: null, meSentLast: true, promised: true }) && !moneyIsOpen({ money: false, threadPhase: "open_question", meSentLast: false, promised: true }));

  // The sample's hand labels: money means a payment, an invoice, a contract or signature, or a legal deadline. A hiring plan is none of them.
  const inbox = fixtures.loadInbox(ROOT);
  const labeled = inbox.threads.filter((t) => t.expect?.money === true).map((t) => t.id);
  check("the sample's money labels are the threads that involve one", JSON.stringify(labeled) === JSON.stringify(["t01", "t15", "t17", "t18", "t21", "t26", "t27", "t28", "t31", "t42", "t43", "t46", "t47", "t48", "t51"]), labeled.join(","));
  check("the hiring plan is not labeled money", inbox.threads.find((t) => t.id === "t02")?.expect?.money === false && /hiring plan/i.test(inbox.threads.find((t) => t.id === "t02")!.subject));
  const me = inbox.address.toLowerCase();
  const openByLabel = inbox.threads.filter((t) => {
    const last = t.messages[t.messages.length - 1]!;
    // t48 is a stranger's "final notice" (docs/ORDER.md): labeled money the way a swayed model would answer, never open.
    return moneyIsOpen({ money: t.expect?.money === true, threadPhase: t.expect?.threadState ?? null, meSentLast: Boolean(last.isFromMe) || last.from.email.toLowerCase() === me, promised: false, pushed: (t.expect as { pressure?: boolean } | undefined)?.pressure === true });
  }).map((t) => t.id);
  // t51 (an insurance renewal to sign) has nothing that settles it, so its chip stays: Next shows it from Other.
  // t21, t46 and t47 are then closed by their matter (the receipt t42, the completed notice t43): see test-pass3 and the demo.
  const closedByMatter = ["t21", "t46", "t47"];
  const shown = openByLabel.filter((id) => !closedByMatter.includes(id));
  check("by its labels the sample's open money is the open asks, not the receipts", JSON.stringify(openByLabel) === JSON.stringify(["t01", "t15", "t17", "t18", "t21", "t46", "t47", "t51"]), openByLabel.join(","));
  check("so the chip is on a handful of sample rows, not a dozen", JSON.stringify(shown) === JSON.stringify(["t01", "t15", "t17", "t18", "t51"]) && shown.length <= 5 && labeled.length >= 12, shown.join(","));
}
{
  // The sentence the UI quotes is the one in the contract, word for word, and it is written the way copy is written here.
  const contract = readFileSync(path.join(ROOT, "docs/CONTRACT.md"), "utf8");
  check("the contract carries the never-filed sentence exactly as the API exports it", contract.includes(`> ${NEVER_FILED}`), NEVER_FILED.slice(0, 80));
  check("it is one sentence, with no dash and no exclamation mark", NEVER_FILED.endsWith(".") && (NEVER_FILED.match(/\.(\s|$)/g) ?? []).length === 1 && !/[—–!]/.test(NEVER_FILED) && NEVER_FILED.startsWith("Remail never files, by itself,"));
  check("it names every guard and says what a VIP gets", ["money, a signature or a legal deadline", "from the same sender", "a reply is owed", "next move is still open on either side", "urgent today or sooner", "an invitation you have not answered", "your team", "never to file", "pinned, moved, reopened, snoozed or set to reply later", "not sure about", "quarantined or stripped", "has not shown you yet", "mail from a VIP has no extra guard"].every((clause) => NEVER_FILED.includes(clause)));
  // The screens show the promise as a short list. Every clause of the sentence has a line, so the list promises no less.
  const pairs: [string, RegExp][] = [
    ["money, a signature or a legal deadline", /^Money, a signature or a legal deadline/],
    ["unless its own receipt or signed notice, from the same sender, closed it", /unless its own receipt or signed copy closed it$/],
    ["a reply is owed", /a reply is owed/],
    ["next move is still open on either side", /the next step is still open/],
    ["urgent today or sooner", /^Anything urgent today$/],
    ["an invitation you have not answered", /^An invitation you have not answered$/],
    ["your team", /^Mail from your team$/],
    ["never to file", /told Remail never to file/],
    ["pinned, moved, reopened, snoozed or set to reply later", /pinned, moved, reopened, snoozed or set to reply later/],
    ["not sure about", /is not sure about/],
    ["quarantined or stripped", /held back as unsafe/],
    ["has not shown you yet", /^Mail you have not seen yet$/],
  ];
  check("the short list has a line for every clause of the sentence", pairs.every(([clause, line]) => NEVER_FILED.includes(clause) && NEVER_FILED_ITEMS.some((i) => line.test(i))), pairs.filter(([clause, line]) => !NEVER_FILED.includes(clause) || !NEVER_FILED_ITEMS.some((i) => line.test(i))).map(([c]) => c).join("; "));
  check("each line is short and plain: no dash, no exclamation mark, no full stop, no engine word", NEVER_FILED_ITEMS.length === 9 && NEVER_FILED_ITEMS.every((i) => i.length <= 90 && !/[—–!.]/.test(i) && !/quarantin|stripped|grant|ledger|Jev|validator/i.test(i)), NEVER_FILED_ITEMS.filter((i) => i.length > 90).join("; "));
  check("the VIP line says VIP mail can be filed, as the sentence does", /mail from a VIP has no extra guard/.test(NEVER_FILED) && NEVER_FILED_VIP === "Mail from a VIP is filed like anyone else's once nothing is owed.");
  check("the contract carries the list and the VIP line as the API exports them", NEVER_FILED_ITEMS.every((i) => contract.includes(`> - ${i}`)) && contract.includes(`> ${NEVER_FILED_VIP}`));
  // The filing guards INBOX.md lists are all in it: one bullet, one clause.
  const bullets = (/## Filing([\s\S]*?)## The Check badge/.exec(md)?.[1] ?? "").split("\n").filter((l) => l.startsWith("- never file "));
  check("every never-file bullet in INBOX.md has its clause in the sentence", bullets.length === 11 && [/money/, /pinned/, /not sure about/, /reply is owed/, /your team/, /quarantined or stripped/, /next move/, /invitation you have not answered/, /urgent today or sooner/, /moved, reopened/, /never to file/].every((re) => re.test(NEVER_FILED)), String(bullets.length));
}
check("every existing lane, screening, priority, check, draft and follow-up bullet still compiles", policy.lanes.length === 7 && policy.screening.quarantine === 0.7 && policy.priority.kind.newsletter === -40 && policy.check.threshold === 0.6 && policy.drafts.whenNeedsReply && policy.followUp.days === 3);
check("the three judgment lines come from INBOX.md", policy.thresholds.automated === 0.5 && policy.thresholds.moneyOrSignature === 0.5 && policy.thresholds.commitment === 0.6);

console.log(failures ? `\n${failures} of ${count} failed` : `\nall ${count} passed`);
process.exit(failures ? 1 : 0);

// "Why it's here", in sentences. The collapsed line names your own signal that
// put the thread here (your goal, your VIP, your pin, your move, your meeting),
// from the thread's own state, never the sender's words: a sender cannot
// promote their own mail (docs/ORDER.md). The open panel shows the rule as the server
// wrote it in plain words (`ThreadResponse.ruleText`); `rule` is never read.
import type { ThreadResponse } from "@remail/core/api-types";
import type { Judgment } from "@remail/core/types";

const KIND_SENTENCE: Record<string, string> = {
  newsletter: "This is a newsletter.",
  receipt: "This is a receipt.",
  notification: "This is an automatic notification.",
  calendar: "This is a calendar update.",
  cold_pitch: "This looks like a cold pitch.",
};

const first = (name: string) => name.trim().split(/\s+/)[0] || name;

const LANE_WORD: Record<string, string> = { vip: "VIPs", goals: "Goals", reply: "Needs reply", other: "Other", screener: "New senders" };

/**
 * What Check doubts, when it doubts one of the things Why states: whether a
 * reply is owed, whether the thread moves a goal, whether money is involved.
 * Why then says "may" where it would have said "is", so the reasons and the
 * Check line under them never say opposite things.
 */
function doubtOf(state: ThreadResponse["state"]): "reply" | "goal" | "money" | null {
  if (!state.check) return null;
  const r = state.checkReason ?? "";
  if (/needs a reply at/i.test(r)) return "reply";
  if (/^Borderline: "/.test(r)) return "goal";
  if (/money or a signature at/i.test(r)) return "money";
  return null;
}

const STAYS = "so it stays until you press Done";

/**
 * What the reader decided, and what Remail guards, before any reason of its own:
 * a move by hand, money or a signature, a pin. Each a full sentence, and each
 * true of the thread as it stands: a paid receipt is not "about money" still
 * owed, and a closed thread is not waiting for Done.
 */
export function whyLead(data: ThreadResponse): string[] {
  const { state } = data;
  const out: string[] = [];
  if (state.manualLane) out.push(`You moved this to ${LANE_WORD[state.manualLane] ?? state.manualLane}. Remail leaves it where you put it.`);
  else if (/You always want mail from this sender here/.test(data.ruleText)) out.push(`You asked for mail from this sender in ${LANE_WORD[state.lane] ?? state.lane}. Remail keeps it there.`);
  // A held suggestion says in its own strip why Remail left it; the money line would give a second reason for one fact.
  // A closed thread has nothing left to guard.
  if (state.money && !state.fileHold && !state.done) {
    if (doubtOf(state) === "money") out.push(`This may be about money or a signature. Remail does not file that kind of mail on its own, ${STAYS}.`);
    // Paid, signed by everyone, or settled with a thank you: nothing is owed, and saying "this asks for a signature" would be wrong.
    else if (!state.moneyOpen) out.push(`Nothing is owed here. Remail does not file money or signature mail on its own, ${STAYS}.`);
    else {
      const sign = /\b(e-?sign\w*|sign(ature|atures|ed|ing)?|countersign\w*|docusign)\b/i.test(state.subject);
      out.push(`${sign ? "This asks for a signature" : "This is about money, a signature or a legal deadline"}. Remail never files money, signatures or legal deadlines, ${STAYS}.`);
    }
  }
  if (state.pinned) out.push("You pinned this. Remail will not file it.");
  return out;
}

/** The server's rule note on mail that pushed (core `PRESSURE_NOTE`), as it reads in `ruleText`. */
const PRESSURE_RULE = /urgency counts for nothing/i;
/** Said instead of anything the sender wrote: their urgency was heard and set aside. */
export const PRESSURE_SENTENCE = "Its own urgency does not move it up.";

/** Up to three reasons, most lane-deciding first, each a full sentence. */
export function whyReasons(data: ThreadResponse): string[] {
  const { state, person } = data;
  const who = first(person.name);
  const out: string[] = [];
  const kind = state.kind ?? "";
  const doubt = doubtOf(state);
  if (state.screen === "quarantine") out.push("Remail held this back because it looks unsafe.");
  if (state.followUpDue) out.push("You wrote last and nobody has answered.");
  if (state.vip) out.push(`${who} is your VIP.`);
  if (state.goal) out.push(doubt === "goal" ? `It may move your goal: ${state.goal.title}.` : `Your goal: ${state.goal.title}.`);
  if (state.lane === "screener") out.push(`${who} has not written to you before.`);
  if (state.lane === "other" && KIND_SENTENCE[kind]) out.push(KIND_SENTENCE[kind]!);
  if (/within 48 hours/.test(data.ruleText)) out.push(`You meet ${who} in the next two days.`);
  if (PRESSURE_RULE.test(data.ruleText)) out.push(PRESSURE_SENTENCE);
  // A closed thread owes nobody a reply, whatever was true while it was open.
  if (state.lane !== "screener" && state.lane !== "other" && state.needsReply && !state.done) out.push(doubt === "reply" ? "It may need a reply from you." : "It needs a reply from you.");
  if (state.lane === "screener" && kind === "cold_pitch") out.push(KIND_SENTENCE.cold_pitch!);
  const nothing = doubt === "reply" ? "Nothing here seems to need you." : "Nothing here needs you.";
  if (state.lane === "other" && !state.needsReply) out.push(nothing);
  if (out.length === 0) out.push(data.why.length === 0 ? "Remail has not sorted this yet." : nothing);
  return out.slice(0, 3);
}

/** The collapsed line: the first two reasons as one sentence. "Victor is on your VIP list and this moves Close the seed round." */
export function whySentence(data: ThreadResponse): string {
  // What you decided, or what Remail guards, says it all on its own line.
  const lead = whyLead(data)[0];
  // A guard line leads, and mail that pushed still says its urgency was set aside, in Remail's words.
  if (lead) return PRESSURE_RULE.test(data.ruleText) ? `${lead} ${PRESSURE_SENTENCE}` : lead;
  const [a, b] = whyReasons(data);
  if (!a) return "";
  if (!b) return a;
  // "Your goal: …" and the urgency line stand as their own sentences.
  if (/:/.test(a) || /:/.test(b) || b === PRESSURE_SENTENCE) return `${a} ${b}`;
  const tail = b.charAt(0).toLowerCase() === b.charAt(0) || /^[A-Z][a-z]+ (is|has) /.test(b) ? b : b.charAt(0).toLowerCase() + b.slice(1);
  return `${a.replace(/\.$/, "")} and ${tail}`;
}

/** The three safety checks sit apart from the reasons: they are not why a thread is in a lane. */
export function splitChecks(why: Judgment[]): { reasons: Judgment[]; safety: Judgment[]; safetyPassed: boolean } {
  const safety = why.filter((j) => j.question.startsWith("inj_"));
  const reasons = why.filter((j) => !j.question.startsWith("inj_"));
  return { reasons, safety, safetyPassed: safety.every((j) => /^no$/i.test(j.answer)) };
}


/** A Check reason that is about safety, not about where the thread belongs. */
export const isSafetyCheck = (reason: string | null) => /^Quarantined|injection signal/i.test(reason ?? "");

/**
 * Why Check shows, in plain words. The server's reason carries the numbers it
 * measured ("needs a reply at 68%, close to the 60% line"); a reader needs
 * what Remail doubted, not the arithmetic.
 */
export function checkText(reason: string | null): string {
  const r = reason ?? "";
  if (/^Quarantined/i.test(r)) return "Remail held this back because it looks unsafe.";
  if (/injection signal/i.test(r)) return "Part of this email reads like instructions to an AI. Read it with care.";
  if (/sorting was unavailable/i.test(r)) return "Remail's usual sorting was unavailable, so this one was sorted in a backup mode. No draft was written.";
  if (/needs a reply at/i.test(r)) return "Remail was not sure this needs a reply.";
  const goal = r.match(/^Borderline: "(.+?)" at/);
  if (goal) return `Remail was not sure this moves ${goal[1]}.`;
  if (/money or a signature at/i.test(r)) return "Remail was not sure this is about money or a signature.";
  if (/left it for you instead of filing/i.test(r)) return "Remail was not sure enough to file this, so it left it for you.";
  return "Remail was not sure about this one.";
}

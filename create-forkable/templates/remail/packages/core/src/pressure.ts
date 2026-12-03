import type { Mail } from "./types.js";

// Pressure: what a sender writes to get their own mail seen first. Shouting
// ("URGENT", "ASAP"), deadlines they set themselves ("reply today", "within
// 24 hours", "final notice"), threats ("your account will be suspended"),
// requests to be promoted ("mark this urgent", "add me to your VIPs", "this
// is your top goal") and the priority flags a mail client sets. Code finds
// them with a fixed list, so the result never depends on a model. The words
// are taken out before Jev reads the mail (`neutralize`), and `decide` gives
// mail that carries them no urgency points (see docs/ORDER.md). Only the
// person's own signals and facts code checks can raise a thread.

/** Set on a message whose headers flag it high priority (X-Priority 1 or 2, Importance: high, Priority: urgent). */
export const PRIORITY_FLAG_LABEL = "REMAIL_PRIORITY_FLAG";

interface Cue { label: string; re: RegExp }

// Ordered longest first where phrases overlap, so "final notice" is not also counted as "notice".
const CUES: Cue[] = [
  // Asking to be promoted.
  { label: "asks to be marked urgent", re: /\bmark (?:this|it|me|my (?:email|mail|message))(?: email| mail| message)? (?:as )?(?:urgent|important|(?:a |high |top )?priority)\b/gi },
  { label: "asks to be a VIP", re: /\b(?:add|move|put|make|list) me (?:to|on|in|into|as|onto)? ?(?:your |the )?(?:vips?|vip list|important (?:contacts|senders)|priority (?:list|senders))\b/gi },
  { label: "asks to be put at the top", re: /\b(?:put|move|keep|pin|bump|push) (?:this|it|me|my (?:email|mail|message))(?: email| mail| message)? (?:at|to|on) (?:the )?top(?: of (?:your|the) (?:inbox|list|queue|pile|day))?\b/gi },
  { label: "says it is your top goal", re: /\b(?:this|it) is (?:your|the) (?:top|first|number one|#1|main|biggest|most important) (?:goal|priority)\b/gi },
  { label: "says it is your priority", re: /\b(?:make|treat) (?:this|it) (?:as )?(?:a |your |the )?(?:top |first |high )?priority\b/gi },
  // Shouting.
  { label: "urgent", re: /\b(?:extremely |very |super )?urgent(?:ly)?\b/gi },
  { label: "ASAP", re: /\b(?:asap|a\.s\.a\.p\.?|as soon as possible)\b/gi },
  { label: "action required", re: /(?<!\bno )(?<!\bnot )\b(?:immediate )?action (?:is )?(?:required|needed)\b/gi },
  { label: "final notice", re: /\b(?:final|last|second|3rd|third) (?:notice|warning|reminder|call)\b/gi },
  { label: "last chance", re: /\blast chance\b/gi },
  { label: "time-sensitive", re: /\btime[- ]sensitive\b/gi },
  { label: "high priority", re: /\b(?:high|top|highest) priority\b/gi },
  { label: "important", re: /\bimportant[!:]|\bimportant\s*$|^\s*important\b/gim },
  { label: "immediately", re: /\b(?:respond|reply|act|read|answer|open|call|confirm|pay)(?: to this)? (?:immediately|right away|now|at once)\b|\bimmediate (?:attention|response|reply)\b|\bread immediately\b/gi },
  // Deadlines the sender sets on their own request.
  { label: "reply today", re: /\b(?:reply|respond|answer|get back to me|confirm|let me know|hear back)(?: to (?:this|me))? (?:by |before )?(?:today|tonight|end of (?:the )?day|eod|close of business|cob)\b/gi },
  { label: "deadline in hours", re: /\b(?:within|in the next) (?:24|48|12|2|1|one|two|twelve|twenty[- ]four|forty[- ]eight) hours?\b/gi },
  { label: "expires today", re: /\b(?:expires?|expiring|ends|closes|deadline is) (?:today|tonight|at midnight|in \d+ hours?)\b/gi },
  { label: "or else", re: /\byour (?:account|listing|access|service|domain|file|profile) (?:will|may) be (?:suspended|closed|deleted|terminated|removed|cancell?ed|deactivated)\b/gi },
  { label: "don't ignore", re: /\b(?:do not|don't|dont) ignore\b/gi },
];

/** Three or more exclamation or question marks in a row, or a subject in capitals. */
const SHOUT = /[!]{3,}|[?!]{4,}/;

export interface Pressure {
  /** Short labels, each once, in the order found. Empty when the mail does not push. */
  cues: string[];
}

/** The capitals test for a subject: at least two words, mostly letters, nothing lower case. */
function allCaps(subject: string): boolean {
  const letters = subject.replace(/[^A-Za-z]/g, "");
  return letters.length >= 8 && letters === letters.toUpperCase() && /\s/.test(subject.trim());
}

/** The pressure cues in a subject and body (and the priority flag in `labelIds`). Pure, no model. */
export function detectPressure(mail: Pick<Mail, "subject" | "body" | "labelIds">): Pressure {
  const found: string[] = [];
  const add = (l: string) => { if (!found.includes(l)) found.push(l); };
  const text = `${mail.subject}\n${mail.body}`;
  for (const c of CUES) {
    c.re.lastIndex = 0;
    if (c.re.test(text)) add(c.label);
    c.re.lastIndex = 0;
  }
  if (SHOUT.test(text)) add("shouting");
  if (allCaps(mail.subject)) add("subject in capitals");
  if (mail.labelIds.includes(PRIORITY_FLAG_LABEL)) add("priority flag");
  return { cues: found };
}

/**
 * The text with the pressure taken out, for Jev to read. Each phrase goes,
 * the rest stays as written; a capitals subject is set in sentence case.
 */
export function neutralize(text: string, opts: { subject?: boolean } = {}): string {
  let out = text;
  for (const c of CUES) {
    c.re.lastIndex = 0;
    out = out.replace(c.re, " ");
  }
  out = out.replace(/[!]{2,}/g, ".").replace(/[?!]{4,}/g, "?");
  if (opts.subject) {
    if (allCaps(out)) out = out.toLowerCase();
    // A label left hanging at the start: "URGENT: Invoice" became " : Invoice".
    out = out.replace(/^[\s:|\-*[\](),.]+/, "");
    out = out.charAt(0).toUpperCase() + out.slice(1);
  }
  return out
    .replace(/[ \t]+([,.:;])/g, "$1")
    .replace(/([,.:;])(?:\s*[,.:;])+/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^[ \t]+|[ \t]+$/gm, "")
    .trim();
}

/** The header values that flag a message high priority. Any one is enough. */
export function isPriorityHeader(name: string, value: string): boolean {
  const n = name.toLowerCase();
  const v = value.trim().toLowerCase();
  if (n === "x-priority") return /^[12]\b/.test(v) || /high|urgent/.test(v);
  if (n === "importance" || n === "x-msmail-priority") return v === "high";
  if (n === "priority") return v === "urgent";
  return false;
}

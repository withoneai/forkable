// Plain words for anything a person reads. The engine keeps its own
// vocabulary (rules as written in INBOX.md, the names of its parts) for
// debugging; these functions turn that into sentences, and `scrubInternal`
// is the last line of defence for text assembled elsewhere. Browser-safe.

const SWAPS: [RegExp, string][] = [
  [/conn_mod_def::[\w:-]+/g, "an action"],
  [/\bJev judges\b/g, "Remail sorts"],
  [/\b[Ww]riter judges\b/g, "Your writing model sorts"],
  [/\bJev screens\b/g, "Remail screens"],
  [/\bJev\b/g, "Remail"],
  [/\bnot judged yet\b/g, "not sorted yet"],
  [/\bnever judged\b/g, "never sorted"],
  [/\bjudged\b/g, "sorted"],
  [/\bjudges\b/g, "sorts"],
  [/\bthe validator\b/gi, "the draft check"],
  [/\bvalidator\b/gi, "draft check"],
  [/\btool-less( mode)?\b/gi, "text only, no actions"],
  [/\boutside the grant\b/gi, "not allowed"],
  [/\bnot in the grant\b/gi, "not connected in One"],
  [/\bon your grant\b/gi, "with the access you gave Remail"],
  [/\b(?:your|the) (?:One )?grant\b/gi, "what you allowed in One"],
  [/\bgranted\b/gi, "allowed"],
  [/\bgrant\b/gi, "permission"],
  [/\bledger\b/gi, "activity record"],
  [/\breconciled?\b/gi, "rechecked"],
  [/\bnoul\b/gi, "yes or no"],
];

/** Replaces the engine's own words (Jev, judged, validator, grant, ledger, raw action ids) with plain ones. Idempotent. */
export function scrubInternal(text: string): string {
  let out = text;
  for (const [re, to] of SWAPS) out = out.replace(re, to);
  return out;
}

const LANE_WORD: Record<string, string> = { vip: "VIPs", goals: "Goals", reply: "Needs reply", other: "Other", screener: "New senders" };
const sentence = (s: string) => {
  const t = s.trim().replace(/[.;:,\s]+$/, "");
  return t ? `${t[0]!.toUpperCase()}${t.slice(1)}.` : "";
};

/** The reason a thread sits in its lane, as INBOX.md writes it, in a plain sentence. */
function baseSentence(base: string): string {
  const [head = "", ...restParts] = base.split(":");
  const rest = restParts.join(":").trim();
  const lane = LANE_WORD[head.trim()] ?? null;
  if (/^quarantined/i.test(base)) return `Remail set this aside: it looks like it was written to steer an AI assistant${rest ? ` (${rest})` : ""}.`;
  if (/^sender screened out/i.test(base)) return "You screened this sender out.";
  if (/^not (judged|sorted) yet/i.test(base)) return "Remail has not sorted this yet.";
  if (/^found by a mailbox search/i.test(base)) return "Remail found this by searching your mailbox for a question you asked. It was stored and not sorted.";
  if (/you moved it here \(the sender is screened out\)/i.test(base)) return "You moved it here, and you screened this sender out.";
  if (/you moved it here/i.test(rest)) return "You moved it here, so it stays here.";
  if (/you always want mail from this sender here/i.test(rest)) return "You always want mail from this sender here.";
  if (/sample expectation/i.test(rest)) return `This sample thread belongs in ${lane ?? "this lane"}.`;
  if (/a receipt, a newsletter or a notification/i.test(rest)) return "It is a receipt, a newsletter or a notification.";
  if (/first-time sender/i.test(rest)) return "This sender has never written to you before, and you have not let them in yet.";
  if (/sender is a VIP/i.test(rest)) return "The sender is on your VIP list, or a VIP is on the thread.";
  if (/goal probability/i.test(rest)) return "It moves one of your goals.";
  if (/needs a reply from me/i.test(rest)) return "Someone is waiting on a reply from you.";
  if (/a calendar invitation/i.test(rest)) return "It is a calendar invitation.";
  if (/everything else/i.test(rest)) return "Nothing in it asks for you.";
  return sentence(scrubInternal(rest || base));
}

/** One parenthetical of a rule ("you meet them within 48 hours") as a sentence. */
function noteSentence(note: string): string {
  const paid = /a receipt for something already settled/i.test(note);
  if (/^money or a signature/i.test(note)) {
    if (/a sender you do not know pushed it/i.test(note)) return "It mentions money or a signature, so Remail never files it for you. A sender you do not know pushed it, so it is not moved up.";
    return paid
      ? "Money or a signature is involved, so Remail never files it for you. It is a receipt for something already settled, so it is not pushed up."
      : /priority at least/i.test(note)
        ? "Money or a signature is involved, so Remail never files it for you and keeps it near the top."
        : "Money or a signature is involved, so Remail never files it for you.";
  }
  if (/urgency counts for nothing/i.test(note)) return "The sender's own urgency counts for nothing, so it does not move it up.";
  if (/^never filed for you: you asked/i.test(note)) return "You asked Remail never to file mail from this sender.";
  if (/^cold pitch/i.test(note)) return "It is a cold pitch from someone you never wrote to or met.";
  if (/sorting was unavailable|Jev down/i.test(note)) return "Remail's usual sorting was unavailable, so your writing model sorted this one.";
  return sentence(scrubInternal(note));
}

/**
 * A stored rule ("reply: needs a reply from me, probability at least 0.6,
 * and the ball is with me (you meet them within 48 hours)") as plain
 * sentences a person can read: no probabilities, no rule syntax, none of the
 * engine's own words. The raw rule stays on the thread for debugging.
 */
export function plainRule(rule: string | null | undefined): string {
  const raw = (rule ?? "").trim();
  if (!raw) return "";
  const notes: string[] = [];
  let base = raw;
  // Trailing parentheticals, outermost only: "… (a) (b)".
  for (;;) {
    const m = /\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*$/.exec(base);
    if (!m || /^quarantined/i.test(base)) break;
    notes.unshift(m[1]!);
    base = base.slice(0, m.index);
  }
  return [baseSentence(base), ...notes.map(noteSentence)].filter(Boolean).join(" ");
}

/** Why a call was refused, in words. One's own code for "outside what the user allowed" is "grant". */
export function plainRefusal(refusal: string | null | undefined): string | null {
  if (!refusal) return null;
  if (refusal === "grant") return "You did not allow this";
  return sentence(scrubInternal(refusal.replace(/[_-]+/g, " "))).replace(/\.$/, "");
}

/** The note on an activity row, in words: no status codes, no internals. */
export function plainNote(note: string | null | undefined): string | null {
  if (!note) return null;
  const n = note.trim();
  if (/^outside the grant$/i.test(n)) return "You did not allow this, so the service was never called";
  if (/^not in the grant$/i.test(n) || /^not connected$/i.test(n)) return "Not connected in One";
  if (/^reconnect_required$/i.test(n)) return "Remail lost its access in One. Sign in again";
  const answered = /^One answered (\d{3})$/i.exec(n);
  if (answered) {
    const code = Number(answered[1]);
    return code === 404 ? "The service did not find it" : code === 401 || code === 403 ? "The service refused the call" : code === 429 ? "The service asked Remail to slow down" : code >= 500 ? "The service had a problem" : "The service did not accept the call";
  }
  return scrubInternal(n).replace(/\b(?:status|code|HTTP) ?[1-5]\d\d\b/gi, "an error").replace(/\banswered [1-5]\d\d\b/gi, "answered with an error");
}

const SHORT_STOP = new Set(["the", "a", "an", "of", "to", "for", "and", "my", "our", "with", "in", "on"]);
export const SHORT_TITLE_MAX = 16;

/**
 * A goal's short title for a row chip, at most 16 characters. The user's own
 * short title when set; else the title itself when it fits; else the title
 * without filler words; else as many of its last words as fit ("Hire 2
 * senior engineers" gives "Senior engineers").
 */
export function shortGoalTitle(title: string, own?: string | null): string {
  const set = (own ?? "").trim();
  if (set) return set.slice(0, SHORT_TITLE_MAX);
  const t = title.trim().replace(/\s+/g, " ");
  if (t.length <= SHORT_TITLE_MAX) return t;
  const cap = (s: string) => (s ? `${s[0]!.toUpperCase()}${s.slice(1)}` : s);
  const words = t.split(" ").filter((w) => !SHORT_STOP.has(w.toLowerCase()));
  if (words.join(" ").length <= SHORT_TITLE_MAX && words.length) return cap(words.join(" "));
  const tail: string[] = [];
  for (let i = words.length - 1; i >= 0; i--) {
    if ([words[i]!, ...tail].join(" ").length > SHORT_TITLE_MAX) break;
    tail.unshift(words[i]!);
  }
  if (tail.length) return cap(tail.join(" "));
  return `${t.slice(0, SHORT_TITLE_MAX - 1)}…`;
}

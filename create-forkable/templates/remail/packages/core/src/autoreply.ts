// Auto-replies are not replies. A vacation or out-of-office responder answers
// from the user's own account, so its message is "from me" and sits in Sent,
// yet the user wrote nothing: the question is still open. Pure functions; the
// mappers mark such a message with AUTO_REPLY_LABEL, and everything that asks
// "did the user write last?" leaves marked messages out.

/** Rides in Mail.labelIds on a message a responder sent for the user. Never written back to the mailbox. */
export const AUTO_REPLY_LABEL = "REMAIL_AUTO_REPLY";

/**
 * How mail programs head an automatic reply, at the start of the subject, in the languages Outlook and the
 * common webmail programs ship: English, German, French, Spanish, Portuguese, Italian, Dutch, Swedish, Danish,
 * Norwegian, Polish, Turkish, Japanese and Chinese. Anchored at the start on purpose: "Re: Out of office next
 * week?" is a person answering a thread about a holiday, not a responder.
 */
const SUBJECT = new RegExp(
  "^\\s*(?:\\[[^\\]]{0,40}\\]\\s*)?(?:" +
    [
      "automatic reply\\b", "auto(?:matic)?[- ]?(?:reply|response)\\b", "autoreply\\b", "auto\\s*:", "out of (?:the )?office\\b", "ooo\\s*[:\\-]", "away from (?:the )?office\\b", "on (?:vacation|holiday|leave)\\s*[:\\-]",
      "automatische antwort\\b", "abwesenheits(?:notiz|nachricht|mitteilung)\\b", "abwesend\\s*:",
      "r[ée]ponse automatique\\b", "absence du bureau\\b", "absent(?:e)? du bureau\\b",
      "respuesta autom[áa]tica\\b", "fuera de (?:la )?oficina\\b",
      "resposta autom[áa]tica\\b", "fora do escrit[óo]rio\\b", "aus[êe]ncia tempor[áa]ria\\b",
      "risposta automatica\\b", "fuori sede\\b", "fuori ufficio\\b",
      "automatisch antwoord\\b", "afwezig(?:heid)?\\s*:", "niet aanwezig\\s*:",
      "autosvar\\b", "automatiskt svar\\b", "automatisk svar\\b", "fr[åa]nvaro\\s*:", "frav[æa]r(?:ende)?\\s*:",
      "automatyczna odpowied[źz]", "odpowied[źz] automatyczna\\b", "otomatik yan[ıi]t\\b",
      "自動返信", "自动回复", "自動回覆", "自動回复",
    ].join("|") +
    ")",
  "i",
);

/** True when the subject is how a responder heads its mail ("Automatic reply: …", "Out of office", "Auto: …"). */
export function isAutoReplySubject(subject: string | null | undefined): boolean {
  return SUBJECT.test(subject ?? "");
}

type Header = { name?: string | null; value?: string | null };

/**
 * True when the headers say a program answered, not a person (RFC 3834 and the usual vendor headers):
 * `Auto-Submitted` other than "no", `X-Autoreply`, `X-Autorespond`, `Precedence: auto_reply`.
 * `X-Auto-Response-Suppress` is not one: it asks others not to answer automatically.
 */
export function isAutoReplyHeaders(headers: Header[] | null | undefined): boolean {
  for (const h of headers ?? []) {
    const name = (h.name ?? "").toLowerCase();
    const value = (h.value ?? "").trim().toLowerCase();
    if (name === "auto-submitted" && value !== "" && !value.startsWith("no")) return true;
    if ((name === "x-autoreply" || name === "x-autorespond") && value !== "" && value !== "no") return true;
    if (name === "precedence" && value === "auto_reply") return true;
  }
  return false;
}

/** What the mappers ask: is this message an automatic reply, going by its headers when the provider gave them, else its subject. */
export function isAutoReply(m: { subject?: string | null; headers?: Header[] | null }): boolean {
  return isAutoReplyHeaders(m.headers) || isAutoReplySubject(m.subject);
}

/** A stored message of the user's own that a responder sent: marked by the mapper, or (rows stored before the mark existed) by its subject. */
export function isOwnAutoReply(m: { isFromMe: boolean; subject: string; labelIds: string[] }): boolean {
  return m.isFromMe && (m.labelIds.includes(AUTO_REPLY_LABEL) || isAutoReplySubject(m.subject));
}

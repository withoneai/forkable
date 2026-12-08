// How a thread's messages read in cat (fetch): each reply without the earlier mail it quotes, long links
// shortened, and a --last N that is over budget split between the N messages from the newest (N1, N3).
// Pure functions, so the smoke can check them on a fixture without a database.

/** A link longer than this reads as its host only (tracking and image links run to hundreds of characters). */
export const LONG_LINK = 80;

/** Long links shortened to their scheme and host, with how many were. */
export function shortenLinks(text: string): { text: string; links: number } {
  let links = 0;
  const out = text.replace(/\bhttps?:\/\/[^\s<>()"'[\]]+/g, (url) => {
    if (url.length <= LONG_LINK) return url;
    const m = /^(https?:\/\/[^/?#]+)/.exec(url);
    if (!m) return url;
    links++;
    return `${m[1]}/...`;
  });
  return { text: out, links };
}

// where a reply's quoted history starts: "On <date>, <name> wrote:" (often wrapped onto a second line),
// an "Original Message" rule, or an Outlook header block ("From: ..." then "Sent:" or "Date:")
const QUOTE_STARTS = [
  /^[ \t]*On [^\n]{0,300}?(?:\n[^\n]{0,300}?)?\bwrote:[ \t]*$/m,
  /^[ \t]*-{2,}[ \t]*Original Message[ \t]*-{2,}/im,
  /^[ \t]*_{8,}[ \t]*\n[ \t]*From:/m,
  /^[ \t]*From:[^\n]+\n[ \t]*(?:Sent|Date):[^\n]+$/m,
  // a help desk reply: a rule, then the earlier comment's "<name>, <Mon> <d>, <yyyy>, <h:mm> <AM|PM> ..." line
  // (mail often puts a narrow no-break space before AM or PM, so any space but a line break counts)
  /^[ \t]*-{10,}[ \t]*\n(?:[ \t]*\n){0,3}[^\n]{1,80},[^\S\n][A-Z][a-z]{2,8}[^\S\n]\d{1,2},[^\S\n]\d{4},?[^\S\n](?:at[^\S\n])?\d{1,2}:\d{2}(?:[^\S\n]?[AaPp]\.?[Mm]\.?)?(?:[^\S\n][A-Za-z0-9+:-]+){0,2}[^\S\n]*$/m,
];
const FORWARD = /^[ \t]*-{2,}[ \t]*Forwarded message[ \t]*-{2,}/im;

/**
 * A reply without the earlier mail it quotes: everything from the first quote marker on, and lines that
 * start with ">". Never empties a message: one that is only a quote (or a forward, whose quoted part is
 * the content) is kept as it is.
 */
export function cutQuoted(text: string): { text: string; cut: number } {
  let at = -1;
  for (const re of QUOTE_STARTS) {
    const m = re.exec(text);
    if (m && (at < 0 || m.index < at)) at = m.index;
  }
  const fwd = FORWARD.exec(text);
  if (fwd && (at < 0 || fwd.index < at)) return { text, cut: 0 };
  let head = at >= 0 ? text.slice(0, at) : text;
  const unquoted = head.split("\n").filter((l) => !/^[ \t]*>/.test(l)).join("\n");
  if (/\S/.test(unquoted)) head = unquoted;
  head = head.trimEnd();
  if (!/\S/.test(head)) return { text, cut: 0 };
  const cut = text.trimEnd().length - head.length;
  return cut > 0 ? { text: head, cut } : { text, cut: 0 };
}

/** A thread's message as cat shows it: quoted history cut from replies (mail only), long links shortened. */
export function tidyMessage(text: string, o: { reply: boolean; mail: boolean }): { text: string; quoteCut: number; links: number } {
  const q = o.reply && o.mail ? cutQuoted(text) : { text, cut: 0 };
  const l = shortenLinks(q.text);
  return { text: l.text, quoteCut: q.cut, links: l.links };
}

/**
 * Characters for each of a thread's newest messages when they do not all fit: newest first, each an even
 * part of what is left, what a short one leaves goes to the longer ones. With too many for `min` each, only
 * the newest that fit are shown (at least the newest one). Returns one share per message, 0 = not shown.
 */
export function shareNewest(lengths: number[], budget: number, min = 400): number[] {
  const n = lengths.length;
  const give = lengths.map(() => 0);
  if (!n) return give;
  const fit = Math.max(1, Math.min(n, Math.floor(budget / min)));
  const shown = lengths.map((_l, i) => i).slice(n - fit);
  let left = Math.max(budget, min);
  const order = [...shown].sort((a, b) => lengths[a]! - lengths[b]! || b - a);
  order.forEach((i, k) => { const g = Math.min(lengths[i]!, Math.floor(left / (order.length - k))); give[i] = g; left -= g; });
  return give;
}

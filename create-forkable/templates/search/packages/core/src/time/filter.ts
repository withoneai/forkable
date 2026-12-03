// The time a search asked for, resolved (audit D, LAUNCH-CONTRACT `timeFilter`): the date
// operators of the searched query folded into one range, written in the reader's zone, with
// the phrase the person used ("last week") when one was read from their words.

import type { ParsedQuery, TimeFilter } from "../api-types.js";
import { isoInZone } from "./format.js";

type Op = Extract<ParsedQuery["clauses"][number], { kind: "op" }>;

export function timeFilterOf(parsed: ParsedQuery, understood: { kind: string; phrase: string; keys: string[] }[], tz: string): TimeFilter | null {
  const ops = parsed.clauses.filter((c): c is Op => c.kind === "op" && !c.negate && ["before", "after", "on", "updated", "during"].includes(c.key));
  if (!ops.length) return null;
  let since: number | null = null, until: number | null = null;
  const lo = (t: string | undefined) => { if (!t) return; const v = Date.parse(t); if (!Number.isNaN(v) && (since === null || v > since)) since = v; };
  const hi = (t: string | undefined) => { if (!t) return; const v = Date.parse(t); if (!Number.isNaN(v) && (until === null || v < until)) until = v; };
  let field: TimeFilter["field"] = "happened";
  for (const o of ops) {
    if (o.key === "updated") field = "edited";
    else if (o.key === "during") field = "due";
    for (const v of o.values) {
      if (v.t === "date") {
        if (o.key === "before") hi(v.resolved.from);
        else if (o.key === "after") lo(v.resolved.from);
        else { lo(v.resolved.from); hi(v.resolved.to); }
      } else if (v.t === "range") { lo(v.from); hi(v.to); }
      else if (v.t === "cmp" && v.resolved) {
        if (v.op === ">" || v.op === ">=") lo(v.resolved); else hi(v.resolved);
      }
    }
  }
  const phrases = understood.filter((u) => u.kind === "date").map((u) => u.phrase.trim());
  const phrase = phrases.length ? phrases.join(", ") : ops.map((o) => o.raw).join(" ");
  return { phrase, since: since === null ? null : isoInZone(since, tz), until: until === null ? null : isoInZone(until, tz), field };
}

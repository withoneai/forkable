// A record's own history (audit D, platform history): what the source says a field was and when,
// read from the record the sync already fetched, so the change log has a past before Searchable
// existed. A value series (HubSpot's propertiesWithHistory: each value a field held, with its time)
// becomes one change per step; change events (Linear's issue history: from, to, when) one change each.

import type { HistorySpec, NormalizeEnv, RawRecord, SearchProfile } from "../contract.js";
import { evalExpr } from "../expr/field.js";
import { resolvePath, tokenizePath } from "../expr/path.js";
import { CTX_ROOTS } from "../expr/template.js";
import { toIso } from "../expr/time.js";
import { readCode, templateCtx } from "../engine/normalize.js";

export interface SourceChange { field: string; from: unknown; to: unknown; at: string }

const ROOTS = new Set<string>(CTX_ROOTS);
const plain = (v: unknown) => (v === undefined || v === "" ? null : v);

function evalUnit(e: HistorySpec["at"], base: ReturnType<typeof templateCtx>, unit: unknown): unknown {
  const first = typeof e === "string" ? e : "path" in e ? e.path : null;
  const t0 = first ? tokenizePath(first)[0] : undefined;
  const rooted = t0?.type === "field" && ROOTS.has(t0.name);
  return evalExpr(e, { ...base, unit }, rooted ? undefined : unit);
}

/** The changes a record's own history describes, oldest first. */
export function historyFromRecord(profile: SearchProfile, raw: RawRecord, env: NormalizeEnv): SourceChange[] {
  if (!profile.history?.length) return [];
  const base = templateCtx(raw, env);
  const out: SourceChange[] = [];
  for (const h of profile.history) {
    const units = resolvePath(base, h.each).map((unit) => ({ unit, at: toIso(evalUnit(h.at, base, unit)) })).filter((u) => u.at) as { unit: unknown; at: string }[];
    units.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (h.value !== undefined) {
      let prev: unknown = undefined;
      for (const u of units) {
        const v = plain(evalUnit(h.value, base, u.unit));
        if (prev !== undefined && JSON.stringify(prev) !== JSON.stringify(v)) out.push({ field: h.field, from: prev, to: v, at: u.at });
        prev = v;
      }
    } else if (h.from !== undefined || h.to !== undefined) {
      for (const u of units) {
        const from = h.from !== undefined ? plain(evalUnit(h.from, base, u.unit)) : null;
        const to = h.to !== undefined ? plain(evalUnit(h.to, base, u.unit)) : null;
        // an event that does not touch this field (a Linear entry that only moved the assignee) is not a change to it
        if (from === null && to === null) continue;
        if (JSON.stringify(from) === JSON.stringify(to)) continue;
        out.push({ field: h.field, from, to, at: u.at });
      }
    }
  }
  // a coded field's history reads as labels too, the same words the row shows
  for (const c of out) { c.from = readCode(profile, env, c.field, c.from); c.to = readCode(profile, env, c.field, c.to); }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

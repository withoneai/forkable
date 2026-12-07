import { useEffect, useRef, useState } from "react";
import { CalendarDays, X } from "lucide-react";
import type { TimeAnchor, TimeFilter } from "@/contract/api-types";
import { Menu } from "@/components/ui/Menu";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Input";
import { cn } from "@/lib/utils";
import { localizeSentence } from "@/lib/when";

/** since / until as the server reads them: calendar dates in the browser's zone, until is the last day included. */
export interface TimeRange { since: string | null; until: string | null }
type Preset = "any" | "today" | "week" | "30d";

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

/** The range each preset means today. A week runs Monday to Sunday, as "this week" does in the box. */
export function presetRange(p: Preset, now = new Date()): TimeRange {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (p === "today") return { since: ymd(today), until: ymd(today) };
  if (p === "week") { const mon = addDays(today, -((today.getDay() + 6) % 7)); return { since: ymd(mon), until: ymd(addDays(mon, 6)) }; }
  if (p === "30d") return { since: ymd(addDays(today, -29)), until: ymd(today) };
  return { since: null, until: null };
}
const LABEL: Record<Preset | "custom", string> = { any: "Any time", today: "Today", week: "This week", "30d": "Last 30 days", custom: "Custom" };

function presetOf(r: TimeRange): Preset | "custom" {
  if (!r.since && !r.until) return "any";
  for (const p of ["today", "week", "30d"] as const) { const x = presetRange(p); if (x.since === r.since && x.until === r.until) return p; }
  return "custom";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Nov 30" from "2026-11-30...", the date the ISO names in its own offset. */
function dayText(iso: string, shiftDays = 0): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + shiftDays));
  const year = d.getUTCFullYear() !== new Date().getFullYear() ? `, ${d.getUTCFullYear()}` : "";
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}${year}`;
}
const atMidnight = (iso: string) => /T00:00(:00(\.0+)?)?/.test(iso);

/** A resolved range in plain words: "Nov 30 to Dec 6", "Dec 3", "Since Nov 30", "Until Dec 6". `until` is exclusive. */
export function rangeText(f: Pick<TimeFilter, "since" | "until">): string {
  // a bound inside a day (a meeting's end, "yesterday afternoon") keeps its time: "Since Nov 25 22:00"
  const clock = (iso: string) => (atMidnight(iso) ? "" : ` ${iso.slice(11, 16)}`);
  const last = f.until ? `${dayText(f.until, atMidnight(f.until) ? -1 : 0)}${clock(f.until)}` : null;
  const first = f.since ? `${dayText(f.since)}${clock(f.since)}` : null;
  if (first && last) return first === last ? first : `${first} to ${last}`;
  if (first) return `Since ${first}`;
  if (last) return `Until ${last}`;
  return "";
}

/** The time control beside sort: Any time, Today, This week, Last 30 days, or two dates. */
export function TimeChip({ value, onChange }: { value: TimeRange; onChange: (r: TimeRange) => void }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const cur = presetOf(value);
  const [from, setFrom] = useState(value.since ?? "");
  const [to, setTo] = useState(value.until ?? "");
  useEffect(() => { if (custom) { setFrom(value.since ?? presetRange("week").since!); setTo(value.until ?? presetRange("today").until!); } }, [custom]); // eslint-disable-line react-hooks/exhaustive-deps
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!custom) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setCustom(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [custom]);
  const bad = !!from && !!to && from > to;
  const label = cur === "custom" ? rangeText({ since: value.since ? `${value.since}T00:00` : null, until: value.until ? `${value.until}T12:00` : null }) : LABEL[cur];

  return (
    <div ref={ref} className="relative inline-flex">
      <Menu open={open} onClose={() => setOpen(false)} align="end"
        items={(["any", "today", "week", "30d", "custom"] as const).map((p) => ({
          key: p, label: LABEL[p], hint: cur === p ? "on" : undefined,
          onSelect: () => { if (p === "custom") setCustom(true); else onChange(presetRange(p)); },
        }))}
        anchor={
          <button type="button" data-testid="time-chip" onClick={() => { setCustom(false); setOpen(!open); }} title="When"
            className={cn("inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs transition-colors hover:bg-card-hover hover:text-foreground", cur === "any" ? "text-muted-foreground" : "font-medium text-foreground")}>
            <CalendarDays className="size-3.5" /><span className={cn(cur === "any" && "hidden @[560px]:inline")}>{label}</span>
          </button>
        } />
      {custom && (
        <div role="dialog" aria-label="Pick dates" data-testid="time-custom"
          className="pop-in absolute right-0 top-full z-40 mt-1 flex w-64 flex-col gap-2.5 rounded-lg border border-border bg-card p-3 shadow-pop">
          <Field label="From"><Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} data-testid="time-from" /></Field>
          <Field label="To, the last day included"><Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} data-testid="time-to" /></Field>
          {bad && <p className="text-11 text-warning-text">The first date comes after the last one.</p>}
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setCustom(false)}>Cancel</Button>
            <Button size="sm" variant="primary" disabled={bad || (!from && !to)} onClick={() => { onChange({ since: from || null, until: to || null }); setCustom(false); }}>Apply</Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** "Nov 30 to Dec 6 ×": the range the search ran with, from the chip or from the words. */
export function RangeNote({ filter, onClear }: { filter: TimeFilter; onClear: (() => void) | null }) {
  const text = rangeText(filter);
  if (!text) return null;
  const what = filter.field === "edited" ? "Changed" : filter.field === "due" ? "Due or closing" : null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-11 text-foreground" data-testid="range-note"
      title={filter.anchor ? `Measured from ${filter.anchor.title}, ${localizeSentence(filter.anchor.human, filter.anchor.at)}` : filter.phrase ? `Read from "${filter.phrase}"` : undefined}>
      <CalendarDays className="size-3 text-muted-foreground" />
      <span className="tnum">{what ? `${what} ${/^(Since|Until) /.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text}` : text}</span>
      {onClear && (
        <button type="button" onClick={onClear} aria-label="Any time" title="Any time" data-testid="range-clear" className="-mr-1 inline-flex size-4 items-center justify-center rounded-full text-muted-foreground hover:bg-card-hover hover:text-foreground">
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

/**
 * A time measured from a thing that could not be applied ("before the renewal" names two things, or
 * none): the sentence says why, and each choice puts its filter in place of the phrase.
 */
export function AnchorNote({ anchor, q, setQ }: { anchor: TimeAnchor; q: string; setQ: (q: string) => void }) {
  if (anchor.state === "resolved") return null;
  const at = q.toLowerCase().indexOf(anchor.phrase.toLowerCase());
  const pick = (filter: string) => setQ(at < 0 ? `${q} ${filter}`.trim() : `${q.slice(0, at)}${filter}${q.slice(at + anchor.phrase.length)}`.replace(/\s{2,}/g, " ").trim());
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 pb-1 text-11 text-muted-foreground" data-testid="anchor-note">
      <CalendarDays className="size-3 shrink-0" />
      <span className="whitespace-normal">{localizeSentence(anchor.note, anchor.thing?.at)}</span>
      {anchor.choices.map((c) => (
        <button key={c.id} type="button" onClick={() => pick(c.filter)} data-testid="anchor-choice"
          className="inline-flex h-6 items-center rounded-full border border-border bg-card px-2 text-11 font-medium text-foreground transition-colors hover:border-border-strong hover:bg-card-hover">
          {c.title}, {c.human.split(", ")[0]}
        </button>
      ))}
    </div>
  );
}

import { Fragment, useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { useCalendar, useOfferTimes, useProposeTime, useSettings } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { addDays, fmtDay, fmtTime, fmtTimeShort, localDay, utcDayToLocalWindow } from "@/lib/calendarLayout";
import { cn, zoneName } from "@/lib/utils";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

interface Slot { start: string; end: string }

/**
 * Pick open slots on your own calendar. "offer" puts them into the reply as a
 * plain sentence; "propose" drafts a reply that proposes them instead of the
 * invite's time. Either way nothing is sent: the draft waits for your Send.
 */
export function OfferTimesPanel({
  mailboxId, threadId, open, onClose, mode, onInsert,
}: {
  mailboxId: string; threadId: string; open: boolean; onClose: () => void; mode: "offer" | "propose"; onInsert?: (text: string) => void;
}) {
  const settingsQ = useSettings(mailboxId);
  const tz = settingsQ.data?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const wh = settingsQ.data?.workingHours ?? { days: [1, 2, 3, 4, 5], startMinute: 540, endMinute: 1080 };
  const offer = useOfferTimes(mailboxId);
  const propose = useProposeTime(mailboxId);
  const [picked, setPicked] = useState<Slot[]>([]);

  useEffect(() => { if (open) setPicked([]); }, [open]);

  const days = useMemo(() => {
    const out: Date[] = [];
    let d = addDays(localDay(new Date(), tz), 1);
    while (out.length < 5) {
      if (wh.days.includes(d.getUTCDay())) out.push(d);
      d = addDays(d, 1);
    }
    return out;
  }, [tz, wh.days]);
  const minutes = useMemo(() => {
    const out: number[] = [];
    for (let m = wh.startMinute; m + 30 <= wh.endMinute; m += 30) out.push(m);
    return out;
  }, [wh.startMinute, wh.endMinute]);

  const from = utcDayToLocalWindow(days[0]!, tz).from;
  const to = utcDayToLocalWindow(days[days.length - 1]!, tz).to;
  const cal = useCalendar(mailboxId, from, to);
  const busy = (cal.data?.events ?? []).filter((e) => e.status !== "cancelled" && !e.allDay && e.myResponse !== "declined");

  const slotAt = (day: Date, minute: number): Slot => {
    const base = new Date(utcDayToLocalWindow(day, tz).from).getTime();
    return { start: new Date(base + minute * 60_000).toISOString(), end: new Date(base + (minute + 30) * 60_000).toISOString() };
  };
  const isBusy = (s: Slot) => busy.some((e) => e.start < s.end && e.end > s.start);
  const toggle = (s: Slot) => {
    setPicked((prev) => prev.some((p) => p.start === s.start) ? prev.filter((p) => p.start !== s.start) : prev.length >= 4 ? prev : [...prev, s].sort((a, b) => a.start.localeCompare(b.start)));
  };

  const run = () => {
    if (mode === "offer") {
      offer.mutate({ threadId, input: { threadId, durationMinutes: 30, slots: picked } }, {
        onSuccess: (r) => {
          // The server checks each slot is still free and writes the sentence; it lands in the reply, where you can edit it.
          onInsert?.(r.text);
          if (!r.stillFree) toast({ title: "A slot was just taken", detail: "It was left out of the reply." });
          onClose();
        },
        onError: (e) => toast({ title: "Could not check those times", detail: e.message, tone: "destructive" }),
      });
    } else {
      propose.mutate({ threadId, slots: picked }, {
        onSuccess: () => { toast({ title: "Reply drafted", detail: "It proposes the times you picked. Read it, then send." }); onClose(); },
        onError: (e) => toast({ title: "Could not draft the reply", detail: e.message, tone: "destructive" }),
      });
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={mode === "offer" ? "Offer times" : "Propose a new time"} size="lg">
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pt-3">
        <p className="shrink-0 text-xs text-muted-foreground">Pick up to 4 half-hour slots. {zoneName(tz)}.</p>
        <div className="min-h-0 flex-1 overflow-y-auto pb-3">
          <div className="grid" style={{ gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(0, 1fr))` }}>
            {/* Shorter than the day labels beside it, so the first hour label can sit on its line like the rest. */}
            <div className="sticky top-0 z-10 h-4 self-start bg-card" />
            {days.map((d) => (
              <div key={d.toISOString()} className="sticky top-0 z-10 bg-card pb-3 text-center text-11 font-medium text-muted-foreground">{fmtDay(d.toISOString(), "UTC", { weekday: "short" })} {fmtDay(d.toISOString(), "UTC", { day: "numeric" })}</div>
            ))}
            {minutes.map((m) => (
              <Fragment key={m}>
                <div className="tnum relative h-6 pr-2 text-right text-10 text-muted-foreground">
                  {m % 60 === 0 && <span className="absolute -top-2 right-2">{new Date(Date.UTC(2000, 0, 1, Math.floor(m / 60))).toLocaleTimeString("en-US", { hour: "numeric", timeZone: "UTC" })}</span>}
                </div>
                {days.map((d, col) => {
                  const s = slotAt(d, m);
                  const taken = isBusy(s);
                  const on = picked.some((p) => p.start === s.start);
                  const full = !on && picked.length >= 4;
                  return (
                    <button
                      key={s.start}
                      type="button"
                      disabled={taken}
                      onClick={() => toggle(s)}
                      aria-pressed={on}
                      aria-label={`${fmtDay(s.start, tz)} ${fmtTime(s.start, tz)}${taken ? ", busy" : ""}`}
                      title={taken ? "Busy" : full ? "Four is the most. Remove one to pick this." : undefined}
                      className={cn(
                        // Hairline hour lines as in the week grid: a full line on the hour, none on the half.
                        // The focus ring is drawn inside the cell: an outline would be cut by the scrolling grid.
                        "tnum relative flex h-6 items-center justify-center border-l border-border text-10 font-medium transition-colors duration-75 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent",
                        m % 60 === 0 && "border-t",
                        col === days.length - 1 && "border-r",
                        taken ? "cursor-not-allowed bg-muted dark:bg-foreground/10" : on ? "rounded-sm bg-accent/15 text-foreground ring-1 ring-inset ring-accent" : full ? "cursor-not-allowed" : "hover:bg-accent/10",
                      )}
                    >
                      {on && fmtTimeShort(s.start, tz)}
                    </button>
                  );
                })}
              </Fragment>
            ))}
            <div className="h-0" />
            {days.map((d, col) => <div key={d.toISOString()} className={cn("h-0 border-l border-t border-border", col === days.length - 1 && "border-r")} />)}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-3 border-t border-border px-4 py-3 max-sm:flex-col max-sm:items-stretch">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {picked.length === 0
            ? <span className="text-xs text-muted-foreground">Nothing picked yet. Grey means you are busy.</span>
            : picked.map((p) => (
              <span key={p.start} className="tnum inline-flex h-6 items-center gap-1 rounded-sm bg-muted pl-1.5 pr-0.5 text-xs text-foreground">
                {fmtDay(p.start, tz)} · {fmtTime(p.start, tz)}
                <button type="button" aria-label={`Remove ${fmtDay(p.start, tz)} ${fmtTime(p.start, tz)}`} onClick={() => toggle(p)} className="inline-flex size-4 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground">
                  <X className="size-3" />
                </button>
              </span>
            ))}
        </div>
        <div className="flex shrink-0 items-center justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          {mode === "offer"
            ? <Button size="sm" variant="primary" disabled={!picked.length} loading={offer.isPending} onClick={run}>Insert into reply</Button>
            : <Button size="sm" variant="primary" disabled={!picked.length} loading={propose.isPending} onClick={run}>Draft the reply</Button>}
        </div>
      </div>
    </Dialog>
  );
}

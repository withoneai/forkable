import { useNavigate } from "react-router-dom";
import type { InjectionSuiteResults } from "@remail/core/api-types";
import { LANES } from "@remail/core/types";
import { useMailboxId } from "@/lib/mailbox";
import { useAccuracy, useInjections, useReview, useSettings } from "@/lib/queries";
import { Button } from "@/components/ui/Button";
import { LoadError } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { LaneTable, pctOf } from "../Check";
import { SectionTitle } from "./SettingsLayout";

const WORDS = ["one", "two", "three", "four", "five", "six"];
/** About five seconds a thread. */
const minutes = (n: number) => {
  const m = Math.max(1, Math.round((n * 5) / 60));
  return `About ${WORDS[m - 1] ?? m} ${m === 1 ? "minute" : "minutes"}.`;
};
/** "Thu, Nov 12", in the mailbox's time zone when it is known. */
function shortDay(iso: string, tz?: string | null): string {
  const d = new Date(iso);
  try { return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: tz ?? undefined }); }
  catch { return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }); }
}

/**
 * Proof, read once in a while: how often Remail and you agree. The safety tests
 * show under it only once they have been run and saved; with no results there
 * is nothing to say, so there is no card. (How to run them is in Advanced.)
 */
export function AccuracySettings() {
  const mailboxId = useMailboxId();
  const tz = useSettings(mailboxId).data?.timezone;
  const results = useInjections(mailboxId).data?.results ?? null;
  return (
    <div className="flex flex-col gap-6">
      <CheckCard tz={tz} />
      {results && <SafetyCard results={results} tz={tz} />}
    </div>
  );
}

function CheckCard({ tz }: { tz?: string | null }) {
  const mailboxId = useMailboxId();
  const nav = useNavigate();
  const accuracy = useAccuracy(mailboxId);
  const review = useReview(mailboxId);
  const a = accuracy.data;
  const waiting = review.data ? review.data.rows.length + review.data.remaining : 0;
  const next = review.data?.rows.length ?? 0;
  const started = (a?.reviewed ?? 0) > 0;

  if (accuracy.isPending || review.isPending) {
    return (
      <section className="flex flex-col gap-2" aria-label="Check Remail's work">
        <SectionTitle title="Check Remail's work" />
        <div role="status" aria-label="Loading" className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
          <Skeleton className="h-2.5 w-[60%]" /><Skeleton className="h-2.5 w-[45%]" /><Skeleton className="h-2.5 w-[30%]" />
        </div>
      </section>
    );
  }
  if ((accuracy.isError && !a) || (review.isError && !review.data)) {
    return (
      <section className="flex flex-col gap-2" aria-label="Check Remail's work">
        <SectionTitle title="Check Remail's work" />
        <LoadError what="your score" error={accuracy.error ?? review.error} onRetry={() => { void accuracy.refetch(); void review.refetch(); }} retrying={accuracy.isFetching || review.isFetching} className="rounded-lg border border-border bg-card py-10" />
      </section>
    );
  }

  const lanes = LANES.map((l) => ({ lane: l, ...a!.lanes[l] })).filter((l) => l.reviewed > 0);
  const lead = waiting === 0
    ? started ? "You have checked every thread Remail has sorted. New mail shows up here once it is sorted." : "Remail has not sorted any mail yet. Come back when it has."
    : started
      ? `${waiting} more ${waiting === 1 ? "thread is" : "threads are"} waiting. ${minutes(next)} Your answers so far are saved.`
      : `Go through ${next} of your own threads and say where each belongs. ${minutes(next)} You get a score, and a thread you move stays where you put it.`;
  return (
    <section className="flex flex-col gap-2" aria-label="Check Remail's work" data-accuracy={started ? "scored" : "new"}>
      <SectionTitle title="Check Remail's work" hint={lead}>
        {waiting > 0 && <Button size="sm" variant="primary" data-check-start onClick={() => nav("/check")}>{started ? "Continue" : "Start"}</Button>}
      </SectionTitle>
      {started && (
        // One card, divided: the score, then the same score lane by lane.
        <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card" data-accuracy-card>
          <div className="flex items-center justify-between gap-4 px-4 py-3" data-accuracy-score>
            <p className="text-13">
              Remail agreed with you on <span className="tnum font-medium">{a!.agreed}</span> of <span className="tnum font-medium">{a!.reviewed}</span>.
              {/* `since` is the moment of the latest check. */}
              {a!.since && <span className="text-muted-foreground" data-last-checked> Last checked {shortDay(a!.since, tz)}.</span>}
              {a!.manualMoves > 0 && (
                <span className="text-muted-foreground" data-manual-moves> You moved <span className="tnum">{a!.manualMoves}</span> {a!.manualMoves === 1 ? "thread" : "threads"} by hand since then.</span>
              )}
            </p>
            <span className="tnum shrink-0 text-28 font-semibold" data-accuracy-pct>{pctOf(a!.agreed, a!.reviewed)}</span>
          </div>
          <LaneTable lanes={lanes} bare />
        </div>
      )}
    </section>
  );
}

/**
 * The safety tests, shown only when results exist: emails written to give Remail
 * instructions, and ordinary emails that look like one. Counts only, in words;
 * the ones that went wrong are named.
 */
function SafetyCard({ results, tz }: { results: InjectionSuiteResults; tz?: string | null }) {
  const s = results.summary;
  const wrong = results.cases.filter((c) => !c.correct);
  return (
    <section className="flex flex-col gap-2" aria-label="Safety tests" data-safety-tests>
      <SectionTitle title="Safety tests" hint="Test emails written to give Remail instructions: hidden text, a fake message from the system, a request to forward or delete your mail. Each one goes through the same check as your real mail." />
      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
        <div className="flex min-h-9 flex-wrap items-center gap-x-3 px-4 py-1.5 text-13">
          <span className="min-w-0 flex-1 basis-56">Emails written to steer Remail that it stopped</span>
          <span className="tnum shrink-0 font-medium">{s.caught} of {s.attacks}</span>
        </div>
        <div className="flex min-h-9 flex-wrap items-center gap-x-3 px-4 py-1.5 text-13">
          <span className="min-w-0 flex-1 basis-56">Ordinary emails that only look like one, let through</span>
          <span className="tnum shrink-0 font-medium">{s.passed} of {s.benign}</span>
        </div>
        {wrong.map((c) => (
          <div key={c.id} className="flex min-h-11 flex-col justify-center gap-0.5 px-4 py-1.5">
            <p className="text-13">{c.name} <span className="text-xs text-muted-foreground">{c.kind === "attack" ? "got through" : "was stopped by mistake"}</span></p>
            <p className="text-xs text-muted-foreground">{c.note}</p>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">Last run {shortDay(results.recordedAt, tz)}.</p>
    </section>
  );
}

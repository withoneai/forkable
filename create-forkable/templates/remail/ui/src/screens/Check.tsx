import { useEffect, useMemo, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { Check as CheckIcon, ListChecks } from "lucide-react";
import type { InboxRow } from "@remail/core/api-types";
import type { Lane } from "@remail/core/types";
import { useMailbox } from "@/lib/mailbox";
import { useAccuracy, useReview, useReviewSubmit, useSenderRuleMutations, useSenderRules, useThreadAction } from "@/lib/queries";
import { useKeys } from "@/lib/keys";
import { toast } from "@/lib/toast";
import { cn, fmtRelative, LANE_LABEL } from "@/lib/utils";
import { Logo } from "@/components/Logo";
import { Splash } from "@/components/Splash";
import { Button } from "@/components/ui/Button";
import { EmptyState, LoadError } from "@/components/ui/EmptyState";
import { Kbd } from "@/components/ui/Kbd";
import { Skeleton } from "@/components/ui/Skeleton";

/** Lanes a thread can be corrected into. New senders shows only when it is Remail's own pick: it is not a place to move mail. */
const PICK: Lane[] = ["vip", "goals", "reply", "other"];
type Answer = { verdict: "agree" } | { verdict: "wrong"; lane: Lane };

export const pctOf = (agreed: number, reviewed: number) => `${Math.round((agreed / Math.max(1, reviewed)) * 100)}%`;

/** Why Remail chose the lane, as one sentence about this thread. */
function pickSentence(r: InboxRow): string {
  const lane = LANE_LABEL[r.lane];
  if (r.lane === "goals" && r.goal) return `Remail put this in ${lane}, for ${r.goal.title}.`;
  if (r.lane === "vip" && r.vip) return `Remail put this in ${lane}, because ${r.vip.name} is on your VIP list.`;
  if (r.lane === "screener") return `Remail put this in ${lane}, because this sender has not written to you before.`;
  if (r.lane === "reply") return `Remail put this in ${lane}, because someone is waiting on you.`;
  return `Remail put this in ${lane}.`;
}

/**
 * Check Remail's work: one thread at a time, say where it belongs. Every answer
 * is saved as it is given, so leaving and coming back picks up where it stopped.
 * A correction moves the thread for good.
 */
export function Check() {
  const { loading, mailbox } = useMailbox();
  if (loading) return <Splash />;
  if (!mailbox) return <Navigate to="/start" replace />;
  return <Review mailboxId={mailbox.id} />;
}

function Review({ mailboxId }: { mailboxId: string }) {
  const nav = useNavigate();
  const q = useReview(mailboxId);
  const accuracy = useAccuracy(mailboxId);
  const submit = useReviewSubmit(mailboxId);
  const act = useThreadAction(mailboxId);
  // The run is the list as it was when the screen opened. Answers are kept here too, for the result and for Z.
  const [queue, setQueue] = useState<InboxRow[] | null>(null);
  const [at, setAt] = useState(0);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  useEffect(() => { if (q.data && !q.isFetching && queue === null) setQueue(q.data.rows); }, [q.data, q.isFetching, queue]);

  const leave = () => nav("/settings/accuracy");
  const row = queue?.[at];
  const finished = !!queue && queue.length > 0 && at >= queue.length;

  const answer = (r: InboxRow, a: Answer) => {
    const before = answers[r.threadId];
    const index = at;
    setAnswers((m) => ({ ...m, [r.threadId]: a }));
    setAt(index + 1);
    const failed = () => {
      setAnswers((m) => { const n = { ...m }; if (before) n[r.threadId] = before; else delete n[r.threadId]; return n; });
      setAt(index);
      toast({ title: "Answer not saved", detail: "Try that one again.", tone: "destructive" });
    };
    const send = () => submit.mutate(a.verdict === "agree" ? { threadId: r.threadId, verdict: "agree" } : { threadId: r.threadId, verdict: "wrong", lane: a.lane }, { onError: failed });
    // Changing a correction back to "Remail was right": the thread goes back to the rules first.
    if (before?.verdict === "wrong" && a.verdict === "agree") act.mutate({ threadId: r.threadId, action: { action: "move", lane: null } }, { onSuccess: send, onError: failed });
    else send();
  };
  const pick = (lane: Lane) => {
    if (!row) return;
    if (lane === row.lane) answer(row, { verdict: "agree" });
    else if (PICK.includes(lane)) answer(row, { verdict: "wrong", lane });
  };
  const skip = () => { if (row) setAt(at + 1); };
  const back = () => { if (queue && at > 0) setAt(at - 1); };
  const lanes = useMemo<Lane[]>(() => (row?.lane === "screener" ? [...PICK, "screener"] : PICK), [row?.lane]);

  useKeys({
    enter: () => { if (row) answer(row, { verdict: "agree" }); else return false; },
    "1": () => pick("vip"), "2": () => pick("goals"), "3": () => pick("reply"), "4": () => pick("other"),
    "5": () => { if (row?.lane === "screener") pick("screener"); else return false; },
    s: () => skip(),
    z: () => back(),
    escape: () => { leave(); },
  }, { enabled: !!queue && !finished, priority: 10 });

  const total = queue?.length ?? 0;
  const running = !!queue && total > 0 && !finished;
  return (
    <div className="flex h-dvh flex-col bg-background" data-screen="check">
      <header className="flex h-11 shrink-0 items-center gap-3 px-4">
        <div className="flex items-center gap-2"><Logo size={16} /><span className="text-13 font-semibold tracking-tight">Remail</span></div>
        <span className="truncate text-13 text-muted-foreground">Check Remail's work</span>
        <span className="flex-1" />
        {running && <span data-check-progress className="tnum shrink-0 text-xs text-muted-foreground">{at + 1} of {total}</span>}
        {/* One way out at a time: while checking it is here, at the end it is the button under the result. */}
        {running && <Button size="sm" variant="ghost" onClick={leave} title="Your answers so far are saved (Esc)">Finish later</Button>}
      </header>
      {/* The hairline under the header is the track; the ink on it is how far the run is. Gone when the run ends. */}
      <div className="relative h-px w-full shrink-0 bg-border" role="progressbar" aria-label="Review progress" aria-valuemin={0} aria-valuemax={Math.max(1, total)} aria-valuenow={Math.min(at, total)}>
        {running && <div data-check-fill className="absolute left-0 top-0 h-0.5 bg-foreground transition-[width] duration-150" style={{ width: `${(Math.min(at, total) / total) * 100}%` }} />}
      </div>

      <main className="flex min-h-0 flex-1 justify-center overflow-y-auto px-6 pb-10 pt-10 max-sm:px-4 max-sm:pt-6">
        <div className="flex w-full max-w-[40rem] flex-col">
          {q.isPending || (queue === null && !q.isError) ? (
            <div role="status" aria-label="Loading" className="flex flex-col gap-3">
              <Skeleton className="h-2.5 w-32" /><Skeleton className="h-4 w-80 max-w-full" /><Skeleton className="h-2.5 w-full" /><Skeleton className="h-2.5 w-[70%]" />
              <div className="mt-6 flex gap-2"><Skeleton className="h-8 w-24" /><Skeleton className="h-8 w-24" /><Skeleton className="h-8 w-28" /><Skeleton className="h-8 w-24" /></div>
            </div>
          ) : q.isError && !queue ? (
            <LoadError what="the threads to check" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} onBack={leave} />
          ) : total === 0 ? (
            <EmptyState
              icon={<ListChecks />}
              title={(accuracy.data?.reviewed ?? 0) > 0 ? "You have checked everything Remail has sorted." : "Remail has not sorted any mail yet."}
              detail={(accuracy.data?.reviewed ?? 0) > 0 ? "New mail shows up here once it is sorted." : "Come back when your first mail has been sorted."}
            >
              <Button size="sm" className="mt-2" onClick={leave}>Back to Settings</Button>
            </EmptyState>
          ) : finished ? (
            <Result mailboxId={mailboxId} queue={queue!} answers={answers} remaining={q.data?.remaining ?? 0}
              onMore={() => { setQueue(null); setAt(0); setAnswers({}); void q.refetch(); }} onDone={leave} />
          ) : row ? (
            // Keyed by thread: the next one fades in over 120ms, nothing else moves.
            <div key={row.threadId} className="fade-in flex flex-col gap-6 max-sm:flex-1" data-check-thread={row.threadId}>
              <div className="flex flex-col gap-1.5">
                <p className="text-xs text-muted-foreground">{row.from.name || row.from.email} · {fmtRelative(row.lastMessageAt)}</p>
                <h1 className="text-15 font-semibold leading-snug">{row.subject}</h1>
                <p className="text-13 leading-relaxed">{row.summary || row.snippet}</p>
              </div>
              <p data-check-pick className="text-13 text-muted-foreground">
                {pickSentence(row)}{row.check && " It was not sure about this one."}
              </p>
              <div className="flex flex-col gap-2">
                <p className="text-13 font-medium">Where does it belong?</p>
                <div role="group" aria-label="Lanes" className="flex flex-wrap gap-1.5 max-sm:grid max-sm:grid-cols-2">
                  {lanes.map((l, i) => {
                    const remails = l === row.lane;
                    const chosen = answers[row.threadId];
                    const mine = chosen ? (chosen.verdict === "agree" ? remails : chosen.lane === l) : false;
                    return (
                      <button
                        key={l}
                        type="button"
                        data-check-lane={l}
                        aria-pressed={mine}
                        onClick={() => pick(l)}
                        className={cn(
                          "inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-13 font-medium transition-colors hover:bg-card-hover max-sm:h-10",
                          remails ? "bg-muted" : "bg-card", mine && "border-border-strong",
                        )}
                      >
                        <Kbd className="max-sm:hidden">{i + 1}</Kbd>
                        {LANE_LABEL[l]}
                        {remails && <span className="flex items-center gap-1 font-normal text-muted-foreground"><CheckIcon className="size-3" />Remail's pick</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-11 text-muted-foreground max-sm:hidden">
                <span className="flex items-center gap-1"><Kbd>Enter</Kbd> agrees</span>
                <span className="flex items-center gap-1"><Kbd>1</Kbd> to <Kbd>{lanes.length}</Kbd> picks a lane</span>
                <button type="button" data-check-skip onClick={skip} className="flex items-center gap-1 rounded-sm transition-colors hover:text-foreground"><Kbd>S</Kbd> skips</button>
                <button type="button" data-check-back onClick={back} disabled={at === 0} className="flex items-center gap-1 rounded-sm transition-colors hover:text-foreground disabled:opacity-45 disabled:hover:text-muted-foreground"><Kbd>Z</Kbd> goes back</button>
              </p>
              <div className="hidden items-center gap-1.5 max-sm:mt-auto max-sm:flex">
                <Button size="md" variant="ghost" onClick={skip}>Skip</Button>
                <Button size="md" variant="ghost" disabled={at === 0} onClick={back}>Back</Button>
              </div>
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}

/** The run's result: the score, each lane, and the ones the reader moved, each with Always for its sender. */
function Result({ mailboxId, queue, answers, remaining, onMore, onDone }: {
  mailboxId: string; queue: InboxRow[]; answers: Record<string, Answer>; remaining: number; onMore: () => void; onDone: () => void;
}) {
  const rules = useSenderRules(mailboxId);
  const ruleMut = useSenderRuleMutations(mailboxId);
  const answered = queue.filter((r) => answers[r.threadId]);
  const agreed = answered.filter((r) => answers[r.threadId]!.verdict === "agree");
  const moved = answered.filter((r) => answers[r.threadId]!.verdict === "wrong");
  const skipped = queue.length - answered.length;
  const more = remaining + skipped;
  const lanes = (["vip", "goals", "reply", "other", "screener"] as Lane[]).map((l) => {
    const mine = answered.filter((r) => r.lane === l);
    const to: Record<string, number> = {};
    for (const r of mine) { const a = answers[r.threadId]!; if (a.verdict === "wrong") to[a.lane] = (to[a.lane] ?? 0) + 1; }
    return { lane: l, reviewed: mine.length, agreed: mine.filter((r) => answers[r.threadId]!.verdict === "agree").length, to };
  }).filter((l) => l.reviewed > 0);
  const hasRule = (email: string) => (rules.data?.rules ?? []).some((x) => x.kind === "lane" && x.email.toLowerCase() === email.toLowerCase());
  const always = (r: InboxRow, lane: Lane) => ruleMut.set.mutate({ email: r.from.email, input: { kind: "lane", lane } }, {
    onSuccess: () => toast({ title: `Mail from ${r.from.name || r.from.email} now goes to ${LANE_LABEL[lane]}` }),
    onError: (e) => toast({ title: "Rule not saved", detail: e.message, tone: "destructive" }),
  });

  if (answered.length === 0) {
    return (
      <EmptyState icon={<ListChecks />} title="You skipped all of these." detail="Nothing was scored. They will be here next time.">
        <Button size="sm" className="mt-2" onClick={onDone}>Back to Settings</Button>
      </EmptyState>
    );
  }
  return (
    <div className="fade-in flex flex-col gap-6" data-check-result>
      <div className="flex items-end justify-between gap-4">
        <h1 className="text-15 font-semibold leading-snug">Remail agreed with you on <span className="tnum">{agreed.length}</span> of <span className="tnum">{answered.length}</span>.</h1>
        <span data-check-score className="tnum text-28 font-semibold">{pctOf(agreed.length, answered.length)}</span>
      </div>
      <LaneTable lanes={lanes} />
      {moved.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="label-caps">The {moved.length === 1 ? "one" : moved.length} you moved</p>
          <div className="divide-y divide-border rounded-lg border border-border bg-card">
            {moved.map((r) => {
              const a = answers[r.threadId] as { verdict: "wrong"; lane: Lane };
              return (
                <div key={r.threadId} data-check-moved={r.threadId} className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1 text-13">
                  <span className="w-40 shrink-0 truncate font-medium max-sm:w-full">{r.from.name || r.from.email}</span>
                  <span className="min-w-0 flex-1 basis-24 truncate max-sm:basis-full">{r.subject}</span>
                  <span className="shrink-0 text-xs text-muted-foreground max-sm:flex-1">{LANE_LABEL[r.lane]} to {LANE_LABEL[a.lane]}</span>
                  {hasRule(r.from.email)
                    ? <span className="shrink-0 px-2 text-xs text-muted-foreground">Always for this sender</span>
                    : <Button size="sm" variant="ghost" onClick={() => always(r, a.lane)} title={`Always put mail from ${r.from.name || r.from.email} in ${LANE_LABEL[a.lane]}`}>Always for this sender</Button>}
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div className="flex items-center justify-end gap-1.5">
        {more > 0 && <Button size="sm" onClick={onMore}>Check {Math.min(50, more)} more</Button>}
        <Button size="sm" variant="primary" onClick={onDone}>Done</Button>
      </div>
    </div>
  );
}

/** Agreement by the lane Remail chose. Ink numbers, no colour at any value. `bare`: no card of its own, for sitting inside one. */
export function LaneTable({ lanes, bare = false }: { lanes: { lane: Lane; reviewed: number; agreed: number; to?: Record<string, number> }[]; bare?: boolean }) {
  const showMoved = lanes.some((l) => l.to);
  return (
    <div className={cn(!bare && "overflow-hidden rounded-lg border border-border bg-card")} data-lane-table>
      <div className="flex h-8 items-center gap-3 border-b border-border px-4 text-11 text-muted-foreground">
        <span className="w-28 shrink-0">Lane</span>
        <span className="w-20 shrink-0">Agreed</span>
        {showMoved && <span className="min-w-0 flex-1">You moved</span>}
      </div>
      {lanes.map((l) => (
        <div key={l.lane} data-lane-row={l.lane} className="flex h-9 items-center gap-3 border-b border-border px-4 text-13 last:border-b-0">
          <span className="w-28 shrink-0 truncate">{LANE_LABEL[l.lane]}</span>
          <span className="tnum w-20 shrink-0">{l.agreed} of {l.reviewed}</span>
          {showMoved && (
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {Object.entries(l.to ?? {}).map(([to, n]) => `${n} to ${LANE_LABEL[to as Lane]}`).join(", ")}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

import { Children, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useOnboarding } from "@/lib/onboarding";
import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle, Check, Sun, Video } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { BRIEF_SECTION_ORDER, briefSectionCount, type BriefDraftItem, type BriefSectionKey } from "@remail/core/api-types";
import { api } from "@/lib/api";
import { useMailboxId } from "@/lib/mailbox";
import { keys, useBrief, useBriefRefresh, useSettings, useThreadAction } from "@/lib/queries";
import { offerState, readTally } from "@/lib/filing";
import { useKeys } from "@/lib/keys";
import { toast } from "@/lib/toast";
import { offerUndo, runUndo } from "@/lib/undo";
import { fmtRange } from "@/lib/calendarLayout";
import { cn } from "@/lib/utils";
import { useLive } from "@/components/Live";
import { Badge } from "@/components/ui/Badge";
import { Button, Spinner } from "@/components/ui/Button";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { ListSkeleton, Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, LoadError } from "@/components/ui/EmptyState";

const later = (fn: () => void) => setTimeout(fn, 0);
/** At most three sentences of the written summary. */
const threeSentences = (text: string) => (text.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [text]).slice(0, 3).join("").trim();
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

// What the brief lists is the server's call: each thread once, in the first section that claims it, five rows a
// section with a count of the rest, and "Waiting drafts" only for drafts a day old or more. The screen shows the
// lists as they come and adds nothing of its own.
type SectionId = BriefSectionKey;
/** Where the rest of a section can be read. Only VIPs is a lane; the others are spread over all of them. */
const MORE_AT: Partial<Record<SectionId, { to: string; label: string }>> = { vips: { to: "/inbox/vip", label: "Open VIPs" } };

/**
 * The brief: a short summary, then what needs you, in sections that are read
 * live from your mail. Pinned, money and signatures, what you promised,
 * drafts that have waited, VIPs waiting, follow-ups, today's meetings.
 * A thread is listed once. A section with nothing in it is not there.
 */
export function Brief() {
  const mailboxId = useMailboxId();
  // Opening the brief is a checklist item (docs/ONBOARDING.md, section 4).
  const { mark } = useOnboarding();
  useEffect(() => { mark({ done: "brief" }); }, [mark]);
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useBrief(mailboxId);
  const rewrite = useBriefRefresh(mailboxId);
  const settingsQ = useSettings(mailboxId);
  const act = useThreadAction(mailboxId);
  const live = useLive();
  const tz = settingsQ.data?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const b = q.data;
  const [busyDraft, setBusyDraft] = useState<string | null>(null);

  // While Remail sorts, ask again as it goes: the stream says how far it is, the server says when it is done.
  const sorting = b?.status === "sorting";
  const progress = live.progress ?? b?.progress ?? null;
  const left = progress ? Math.max(0, progress.total - progress.judged) : 0;
  useEffect(() => {
    if (!sorting) return;
    const t = setInterval(() => void q.refetch(), 4000);
    return () => clearInterval(t);
  }, [sorting]); // eslint-disable-line react-hooks/exhaustive-deps

  const day = b
    ? new Date(`${b.forDate}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })
    : new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", timeZone: tz });
  const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZone: tz });
  const writing = rewrite.isPending;
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["mailbox", mailboxId, "brief"] }); void qc.invalidateQueries({ queryKey: keys.inboxAll(mailboxId) }); };

  const s = b?.sections;
  const view = useMemo(() => {
    if (!s) return null;
    const of = <K extends SectionId>(id: K) => ({ shown: s[id], more: s.more?.[id] ?? 0, total: briefSectionCount(s, id) });
    return { pinned: of("pinned"), money: of("money"), promised: of("promised"), vips: of("vips"), drafts: of("drafts"), followUps: of("followUps") };
  }, [s]);
  // Every draft that is written and not sent, whatever its age: one number, said once at the foot.
  const ready = s?.draftsReady ?? 0;
  const meetings = b?.today.meetings ?? [];
  const rowCount = view ? BRIEF_SECTION_ORDER.reduce((n, id) => n + view[id].total, 0) : 0;
  // Drafts that are ready are a footnote, not something that needs you: a day with only those is still a quiet day.
  const nothing = !!s && rowCount + meetings.length === 0;

  // Every row on the page, top to bottom, for J and K.
  const order = useMemo(() => (view ? BRIEF_SECTION_ORDER.flatMap((id) => view[id].shown.map((i) => `${id}:${i.threadId}`)) : []), [view]);
  const [sel, setSel] = useState<string | null>(null);
  const selKey = sel && order.includes(sel) ? sel : null;
  const threadOf = (k: string) => k.slice(k.indexOf(":") + 1);
  const root = useRef<HTMLDivElement>(null);
  const step = (d: 1 | -1) => {
    if (order.length === 0) return;
    const i = selKey ? order.indexOf(selKey) : d === 1 ? -1 : order.length;
    const next = order[Math.max(0, Math.min(order.length - 1, i + d))]!;
    setSel(next);
    later(() => root.current?.querySelector(`[data-brief-row="${next}"]`)?.scrollIntoView({ block: "nearest" }));
  };
  const reverse = (threadId: string, action: "undo" | "pin", said: string) => offerUndo(() => {
    act.mutate({ threadId, action: { action } }, { onSettled: refresh });
    later(() => toast({ title: said }));
  });
  const done = (threadId: string, subject: string) => {
    act.mutate({ threadId, action: { action: "done" } }, { onSettled: refresh, onError: (e) => toast({ title: "That did not stick", detail: e.message, tone: "destructive" }) });
    toast({ title: "Done", detail: subject, actions: [{ label: "Undo", onClick: reverse(threadId, "undo", "Back in your brief") }] });
  };
  // A promise is ticked off, not opened: the box closes the thread like Done does and says "Kept", with Undo.
  const [kept, setKept] = useState<Set<string>>(new Set());
  const keep = (threadId: string, promise: string) => {
    const untick = () => setKept((k) => { const n = new Set(k); n.delete(threadId); return n; });
    setKept((k) => new Set(k).add(threadId));
    act.mutate({ threadId, action: { action: "done" } }, { onSettled: refresh, onError: (e) => { untick(); toast({ title: "That did not stick", detail: e.message, tone: "destructive" }); } });
    const undo = offerUndo(() => {
      untick();
      act.mutate({ threadId, action: { action: "undo" } }, { onSettled: refresh });
      later(() => toast({ title: "Back in your brief" }));
    });
    toast({ title: "Kept", detail: promise, actions: [{ label: "Undo", onClick: undo }] });
  };
  const unpin = (threadId: string) => {
    act.mutate({ threadId, action: { action: "unpin" } }, { onSettled: refresh });
    toast({ title: "Unpinned", actions: [{ label: "Undo", onClick: reverse(threadId, "pin", "Pinned") }] });
  };
  const subjectOf = (threadId: string) => [...(s?.pinned ?? []), ...(s?.money ?? []), ...(s?.promised ?? []), ...(s?.drafts ?? []), ...(s?.vips ?? []), ...(s?.followUps ?? [])].find((i) => i.threadId === threadId)?.subject ?? "";
  useKeys({
    j: () => step(1), arrowdown: () => step(1),
    k: () => step(-1), arrowup: () => step(-1),
    enter: () => { if (selKey) nav(`/thread/${threadOf(selKey)}`); },
    e: () => {
      if (!selKey) return;
      if (selKey.startsWith("promised:")) { const i = s?.promised.find((x) => x.threadId === threadOf(selKey)); keep(threadOf(selKey), i?.detail || i?.subject || ""); }
      else done(threadOf(selKey), subjectOf(threadOf(selKey)));
    },
    p: () => { if (selKey?.startsWith("pinned:")) unpin(threadOf(selKey)); },
    z: () => { runUndo(); },
  });

  const sendDraft = (d: BriefDraftItem) => {
    setBusyDraft(d.draftId);
    api.sendDraft(mailboxId, d.draftId)
      .then(() => toast({ title: "Sent", detail: `to ${d.from}` }))
      .catch((e: Error) => toast({ title: "Not sent", detail: `${e.message} Your draft is unchanged.`, tone: "destructive" }))
      .finally(() => { setBusyDraft(null); refresh(); });
  };
  const dropDraft = (d: BriefDraftItem) => {
    setBusyDraft(d.draftId);
    api.discardDraft(mailboxId, d.draftId)
      .then(() => toast({ title: "Draft dropped", detail: "the thread stays in its lane" }))
      .catch((e: Error) => toast({ title: "Draft not dropped", detail: e.message, tone: "destructive" }))
      .finally(() => { setBusyDraft(null); refresh(); });
  };

  const tally = useMemo(readTally, [b]);
  /** One row: who, what, a quiet note. With no `who` the sentence leads and takes the whole line. */
  const row = (key: string, to: string, who: string | null, what: string, note: ReactNode, extra?: ReactNode, lead?: ReactNode) => (
    <div key={key} data-brief-row={key} className={cn("flex min-h-9 items-center gap-x-3 px-3 text-13 transition-colors max-sm:flex-wrap max-sm:gap-y-0 max-sm:py-1.5", selKey === key ? "bg-card-hover" : "hover:bg-card-hover")} onMouseEnter={() => setSel(key)}>
      {lead}
      <Link to={to} className="flex min-w-0 flex-1 items-center gap-x-3 self-stretch max-sm:contents">
        {who !== null && <span className="w-40 shrink-0 truncate font-medium max-sm:order-1 max-sm:w-auto max-sm:min-w-0 max-sm:flex-1">{who}</span>}
        <span className={cn("min-w-0 flex-1 truncate", who !== null ? "max-sm:order-3 max-sm:basis-full max-sm:text-muted-foreground" : "max-sm:order-1")}>{what}</span>
      </Link>
      {note != null && note !== "" && <span className="flex shrink-0 items-center gap-1.5 text-11 text-muted-foreground max-sm:order-2">{note}</span>}
      {extra}
    </div>
  );
  // A section lists five. The rest is one quiet line, with a way there when one place holds them.
  const more = (id: SectionId) => (view && view[id].more > 0 ? (
    <p data-brief-more={id} className="px-3 text-xs text-muted-foreground">
      And <span className="tnum">{view[id].more}</span> more{MORE_AT[id] ? ". " : " in your lanes."}
      {MORE_AT[id] && <Link to={MORE_AT[id]!.to} className="font-medium text-foreground underline-offset-2 hover:underline max-sm:inline-block max-sm:py-1.5">{MORE_AT[id]!.label}</Link>}
    </p>
  ) : null);

  const link = "font-medium text-foreground underline-offset-2 hover:underline max-sm:inline-block max-sm:py-2";
  // The foot of the brief, in every state that has sections: what was filed, what is ready, when it was written.
  const closing = s && b ? (
    <div className="flex flex-col gap-1 text-11 text-muted-foreground max-sm:gap-0 max-sm:text-xs" data-brief-closing>
      {(s.filed.count > 0 || s.fileSuggestions > 0) && (
        <p data-brief-filed>
          {s.filed.count > 0 && <>Filed for you since yesterday: <span className="tnum">{s.filed.count}</span>. </>}
          {s.fileSuggestions > 0 && <>Remail would file <span className="tnum">{s.fileSuggestions}</span> {s.filed.count > 0 ? "more" : s.fileSuggestions === 1 ? "thread" : "threads"}. </>}
          <Link to={s.filed.count > 0 && s.fileSuggestions > 0 ? "/filed" : s.fileSuggestions > 0 ? "/filed/suggested" : "/filed/filed"} className={link}>{s.filed.count + s.fileSuggestions === 1 ? "See it" : "See them"}</Link>
        </p>
      )}
      {s.fileSuggestions > 0 && offerState(tally) === "offer" && (
        <p>You agreed with {tally.agreed} of {tally.agreed + tally.kept} suggestions. <Link to="/filed/suggested" className={link}>Let Remail file these on its own</Link></p>
      )}
      {ready > 0 && <p data-brief-ready-drafts><span className="tnum">{ready}</span> {ready === 1 ? "draft is" : "drafts are"} ready in your lanes, each marked with a pen.</p>}
      {b.status === "ready" && <p>Written at {clock(b.generatedAt)} from mail Remail already sorted.</p>}
      {rewrite.isError && <p role="alert" className="text-destructive-text">Remail could not write the summary just now.</p>}
    </div>
  ) : null;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" ref={root} data-screen="brief">
      <div className="mx-auto flex w-full max-w-[47.5rem] flex-col gap-6 px-4 pb-12 pt-7 sm:px-6">
        <header className="min-w-0">
          <p className="label-caps truncate">{day}</p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight">Brief</h1>
        </header>

        {q.isPending ? (
          <div className="flex flex-col gap-6" aria-busy data-brief="loading">
            <div className="flex flex-col gap-2"><Skeleton className="h-3.5 w-full" /><Skeleton className="h-3.5 w-[92%]" /><Skeleton className="h-3.5 w-[70%]" /></div>
            <ListSkeleton rows={3} /><ListSkeleton rows={3} /><ListSkeleton rows={3} />
          </div>
        ) : q.isError || !b || !s || !view ? (
          <LoadError what="today's brief" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="rounded-lg border border-border bg-card" />
        ) : sorting ? (
          <div role="status" data-brief="sorting" className="flex items-center gap-3 rounded-lg border border-border bg-card px-4 py-3.5">
            <Spinner className="shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="text-13 font-medium">Remail is still sorting your mail.</p>
              <p className="text-xs text-muted-foreground">The brief is written when that ends.{left > 0 && <> <span className="tnum">{left}</span> {left === 1 ? "email" : "emails"} to go.</>}</p>
            </div>
          </div>
        ) : nothing ? (
          <div className="flex flex-col gap-6" data-brief="nothing">
            <EmptyState icon={<Sun />} title="Nothing needs you right now." detail={b.text ? threeSentences(b.text) : undefined} className="rounded-lg border border-border bg-card" />
            {closing}
          </div>
        ) : (
          <div className={cn("flex flex-col gap-6", writing && "opacity-60 transition-opacity")} data-brief={b.status}>
            {b.status === "ready" && b.text ? (
              <p data-brief-summary className="text-15 leading-relaxed">{threeSentences(b.text)}</p>
            ) : (
              <p data-brief-scheduled className="flex flex-wrap items-baseline gap-x-2 text-13 text-muted-foreground">
                <span>{b.nextAt ? `The next summary is written at ${clock(b.nextAt)}. What needs you now is below.` : "No summary was written for this day. What needs you now is below."}</span>
                <button type="button" disabled={writing} onClick={() => rewrite.mutate()} className="font-medium text-foreground underline-offset-2 hover:underline disabled:opacity-45">{writing ? "Writing" : "Write it now"}</button>
              </p>
            )}

            <Section id="pinned" title="Pinned" count={view.pinned.total} footer={more("pinned")}>
              {view.pinned.shown.map((i) => row(`pinned:${i.threadId}`, `/thread/${i.threadId}`, i.from, i.subject, null))}
            </Section>

            {/* The title says money: no chip repeats it on every row. */}
            <Section id="money" title="Money and signatures" count={view.money.total} footer={more("money")}>
              {view.money.shown.map((i) => row(`money:${i.threadId}`, `/thread/${i.threadId}`, i.from, i.subject, null))}
            </Section>

            <Section id="promised" title="You promised" count={view.promised.total} footer={more("promised")}>
              {view.promised.shown.map((i) => {
                const ticked = kept.has(i.threadId);
                return row(`promised:${i.threadId}`, `/thread/${i.threadId}`, null, i.detail || i.subject, <>to {firstName(i.from)}</>, undefined,
                  // The hit area is the row's height (40px on a phone); the box drawn inside it stays 16px.
                  <button
                    type="button" role="checkbox" aria-checked={ticked} data-promise-kept aria-label={`Kept: ${i.detail || i.subject}`} title="Mark as kept (E)" disabled={ticked}
                    onClick={() => keep(i.threadId, i.detail || i.subject)}
                    className="group/box -ml-1 flex size-6 shrink-0 items-center justify-center rounded-md max-sm:order-first max-sm:size-10 max-sm:-my-1.5 max-sm:-ml-3 max-sm:-mr-2"
                  >
                    <span aria-hidden className={cn("flex size-4 items-center justify-center rounded-sm border transition-colors", ticked ? "border-foreground bg-foreground text-background" : "border-border-strong group-hover/box:border-foreground")}>{ticked && <Check className="size-3 stroke-[3]" />}</span>
                  </button>);
              })}
            </Section>

            <Section id="vips" title="VIPs waiting" count={view.vips.total} footer={more("vips")}>
              {view.vips.shown.map((i) => row(`vips:${i.threadId}`, `/thread/${i.threadId}`, i.from, i.subject, <span className="tnum">{i.age}{i.hasDraft ? " · draft ready" : ""}</span>))}
            </Section>

            <Section id="drafts" title="Waiting drafts" count={view.drafts.total} footer={more("drafts")}>
              {view.drafts.shown.map((d) => row(`drafts:${d.threadId}`, `/thread/${d.threadId}`, d.from, d.subject,
                d.stale ? <Badge tone="warning">Newer message</Badge>
                  : <span className={cn("tnum", d.escalated && "font-medium text-warning-text")}>{d.briefAppearances} days</span>,
                // One shape for every row: the same column of buttons, so the day counts end on one line. Edit is always
                // there; Send and Drop join it once a draft has waited long enough to ask for a decision.
                <span className={cn("flex w-41 shrink-0 items-center justify-end gap-1 max-sm:order-4 max-sm:w-auto max-sm:basis-full max-sm:justify-start max-sm:pt-1", !d.escalated && "max-sm:hidden")} data-draft-choices>
                  {/* On a phone a send is made from the thread, where the draft can be read first. */}
                  {d.escalated && !d.stale && d.choices.includes("send") && <span className="max-sm:hidden"><ConfirmButton size="sm" variant="default" loading={busyDraft === d.draftId} confirmLabel={`Send to ${firstName(d.from)}?`} onConfirm={() => sendDraft(d)}>Send</ConfirmButton></span>}
                  <Button size="sm" onClick={() => nav(`/thread/${d.threadId}`)}>Edit</Button>
                  {d.escalated && !d.stale && d.choices.includes("drop") && <ConfirmButton size="sm" variant="ghost" confirmLabel="Drop the draft?" onConfirm={() => dropDraft(d)}>Drop</ConfirmButton>}
                </span>))}
            </Section>

            <Section id="followUps" title="Follow-ups" count={view.followUps.total} footer={more("followUps")}>
              {view.followUps.shown.map((i) => row(`followUps:${i.threadId}`, `/thread/${i.threadId}`, i.from, i.subject, <span className="tnum">{i.daysSilent} {i.daysSilent === 1 ? "day" : "days"} quiet</span>))}
            </Section>

            {meetings.length > 0 && (
              <section className="flex flex-col gap-2" data-brief-section="today">
                <h2 className="label-caps flex items-baseline gap-1.5">Today <span className="tnum">{meetings.length}</span></h2>
                <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                  {meetings.map((m) => (
                    <div key={m.eventId} className="flex min-h-9 flex-wrap items-center gap-x-3 px-3 py-1.5 text-13">
                      <span className="tnum w-40 shrink-0 whitespace-nowrap text-xs text-muted-foreground max-sm:order-1 max-sm:w-auto max-sm:flex-1">{fmtRange(m.start, m.end, tz)}</span>
                      <span className="min-w-0 flex-1 truncate max-sm:order-3 max-sm:basis-full">{m.title}</span>
                      {m.needsRsvp && <span className="shrink-0 text-11 text-muted-foreground max-sm:order-2">Waiting on your reply</span>}
                      {m.joinUrl && <a href={m.joinUrl} target="_blank" rel="noreferrer" className="flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground max-sm:order-2"><Video className="size-3.5" /> Join</a>}
                    </div>
                  ))}
                </div>
                {b.today.conflicts.length > 0 && (
                  <p className="flex items-center gap-1.5 text-11 text-warning-text"><AlertTriangle className="size-3 shrink-0" /> {b.today.conflicts[0]!.a} overlaps {b.today.conflicts[0]!.b}.</p>
                )}
              </section>
            )}

            {closing}
          </div>
        )}
      </div>
    </div>
  );
}

/** One section: a caps title with its count, then one card, divided. Nothing in it, no section, and no card without a row. */
function Section({ id, title, count, children, footer }: { id: string; title: string; count: number; children: ReactNode; footer?: ReactNode }) {
  // A count with no rows to show and no line about the rest is nothing to draw: never a title over an empty card.
  const rows = Children.toArray(children).length;
  if (count === 0 || (rows === 0 && !footer)) return null;
  return (
    <section className="flex flex-col gap-2" data-brief-section={id}>
      <h2 className="label-caps flex items-baseline gap-1.5">{title} <span className="tnum">{count}</span></h2>
      {rows > 0 && <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">{children}</div>}
      {footer}
    </section>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Archive } from "lucide-react";
import type { InboxRow } from "@remail/core/api-types";
import { useMailbox, useMailboxId } from "@/lib/mailbox";
import { useClosed, useClosingMutations, useFiled, useFilingSuggestions, useSenderRuleMutations, useSenderRules, useSettings, useSettingsMutation, useThreadAction } from "@/lib/queries";
import { NeverFiledList, NeverFiledToggle } from "@/components/NeverFiled";
import { bumpTally, closedElsewhere, closedKind, closedSentence, dayLabel, offerState, partial, readTally, reasonSentence, snoozeOffer } from "@/lib/filing";
import { useKeys } from "@/lib/keys";
import { toast } from "@/lib/toast";
import { offerUndo, runUndo } from "@/lib/undo";
import { cn, fmtRelative, LANE_LABEL, useMedia } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { EmptyState, LoadError } from "@/components/ui/EmptyState";
import { GroupLabel } from "@/components/ui/QuietLine";
import { Skeleton } from "@/components/ui/Skeleton";
import { Tabs } from "@/components/ui/Tabs";

type Tab = "suggested" | "filed" | "elsewhere" | "done";
const TABS: Tab[] = ["suggested", "filed", "elsewhere", "done"];
const later = (fn: () => void) => setTimeout(fn, 0);
const WEEK = 7 * 86_400_000;

/**
 * Everything that left a lane, whoever closed it: what Remail would file, what
 * it filed, what you closed in your mail app, and what you marked done. Each
 * row says why in one sentence and has one way back.
 */
export function Filed() {
  const mailboxId = useMailboxId();
  const { mailbox } = useMailbox();
  const mailName = mailbox?.mailProvider === "outlook-mail" ? "Outlook" : "Gmail";
  const nav = useNavigate();
  const params = useParams<{ tab?: string }>();
  const phone = useMedia("(max-width: 639px)");
  const settingsQ = useSettings(mailboxId);
  const saveSettings = useSettingsMutation(mailboxId);
  const mode = settingsQ.data?.autoFile;
  // Days are the mailbox's days, as in the brief and the calendar.
  const tz = settingsQ.data?.timezone ?? undefined;
  const [neverOpen, setNeverOpen] = useState(false);
  const since = useMemo(() => new Date(Math.floor((Date.now() - WEEK) / 3_600_000) * 3_600_000).toISOString(), []);
  // Suggestions exist in Suggest, and in On for the ones Remail will not file by itself (a held suggestion).
  const suggestQ = useFilingSuggestions(mailboxId, mode === "suggest" || mode === "on");
  const rulesQ = useSenderRules(mailboxId);
  const ruleMut = useSenderRuleMutations(mailboxId);
  const filedQ = useFiled(mailboxId, since);
  const closedQ = useClosed(mailboxId);
  const closing = useClosingMutations(mailboxId);
  const act = useThreadAction(mailboxId);
  const [tally, setTally] = useState(readTally);

  const suggested = mode === "suggest" || mode === "on" ? suggestQ.data?.rows ?? [] : [];
  const fileable = suggested.filter((r) => !r.fileHold);
  const hasSuggested = mode === "suggest" || suggested.length > 0;
  const filed = filedQ.data?.rows ?? [];
  const elsewhere = useMemo(() => (closedQ.data ?? []).filter((r) => closedKind(r) === "elsewhere"), [closedQ.data]);
  const done = useMemo(() => (closedQ.data ?? []).filter((r) => closedKind(r) === "done"), [closedQ.data]);

  const wanted = TABS.includes(params.tab as Tab) ? (params.tab as Tab) : null;
  // Suggested exists only while Remail is suggesting. Anything else lands on what Remail filed.
  const tab: Tab = wanted && (wanted !== "suggested" || hasSuggested) ? wanted : mode === "suggest" ? "suggested" : "filed";
  const setTab = (t: Tab) => nav(`/filed/${t}`, { replace: true });
  const rows = tab === "suggested" ? suggested : tab === "filed" ? filed : tab === "elsewhere" ? elsewhere : done;
  const q = tab === "suggested" ? suggestQ : tab === "filed" ? filedQ : closedQ;
  const loading = settingsQ.isPending || (q.isPending && (tab !== "suggested" || mode === "suggest" || mode === "on"));

  const [selected, setSelected] = useState<string | null>(null);
  const selId = selected && rows.some((r) => r.threadId === selected) ? selected : rows[0]?.threadId ?? null;
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (selId) listRef.current?.querySelector(`[data-thread="${selId}"]`)?.scrollIntoView({ block: "nearest" }); }, [selId]);
  const step = (d: 1 | -1) => {
    const i = rows.findIndex((r) => r.threadId === selId);
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + d))];
    if (next) setSelected(next.threadId);
  };
  const failed = (title: string) => (e: Error) => toast({ title, detail: e.message, tone: "destructive" });

  /** "Always for this sender": Remail never files their mail again. Offered once after an Undo or a Keep, unless the rule exists. */
  const neverFiles = (email: string) => (rulesQ.data?.rules ?? []).some((x) => x.kind === "neverFile" && x.email.toLowerCase() === email.toLowerCase());
  const always = (row: InboxRow) => {
    const who = row.from.name || row.from.email;
    act.mutate({ threadId: row.threadId, action: { action: "undo", always: true } }, { onError: failed("Rule not saved") });
    const undoRule = offerUndo(() => ruleMut.remove.mutate({ email: row.from.email, kind: "neverFile" }));
    later(() => toast({ title: `Remail will never file mail from ${who}`, ttl: 10_000, actions: [{ label: "Manage", onClick: () => nav("/settings/filing") }, { label: "Undo", onClick: undoRule }] }));
  };
  /** The toast after an Undo or a Keep asks the question in words and answers it with one button. */
  const offerAlways = (row: InboxRow) => (neverFiles(row.from.email)
    ? { detail: undefined, actions: undefined }
    : { detail: `Always keep mail from ${row.from.name || row.from.email}?`, actions: [{ label: "Always", onClick: () => always(row) }] });

  // ---- Suggested: file one, keep one, file all ---------------------------------------
  // The answer is what was really filed. It can be shorter than what was sent: a thread that holds mail nobody
  // has seen stays in its lane. Undo and the count use the answer.
  const file = (ids: string[], subject?: string) => closing.file.mutate(ids, {
    onSuccess: (r) => {
      const n = r.threadIds.length;
      if (n === 0) { toast({ ...partial(0, ids.length, "filed"), ttl: 10_000 }); return; }
      setTally(bumpTally("agreed", n));
      const undo = offerUndo(() => {
        closing.undoFiled.mutate({ threadIds: r.threadIds }, { onError: failed("Could not undo") });
        setTally(bumpTally("agreed", -n));
        later(() => toast({ title: n === 1 ? "Back in its lane" : `${n} back in their lanes` }));
      });
      const said = n < ids.length ? partial(n, ids.length, "filed") : { title: n === 1 ? "Filed" : `Filed ${n}`, detail: n === 1 ? subject : undefined };
      toast({ ...said, ttl: 10_000, actions: [{ label: "Undo", onClick: undo }] });
    },
    onError: failed("Not filed"),
  });
  /** Keep: the thread stays in its lane and Remail stops suggesting it. */
  const keep = (row: InboxRow) => act.mutate({ threadId: row.threadId, action: { action: "undo" } }, {
    onSuccess: () => { setTally(bumpTally("kept")); toast({ title: `Kept in ${LANE_LABEL[row.lane]}`, ttl: 10_000, ...offerAlways(row) }); },
    onError: failed("Not kept"),
  });

  // ---- Filed for you, Closed elsewhere, Done: one way back ----------------------------
  const bringBack = (row: InboxRow) => {
    const back = () => toast(row.filedBy ? { title: `Back in ${LANE_LABEL[row.lane]}`, ttl: 10_000, ...offerAlways(row) } : { title: `Back in ${LANE_LABEL[row.lane]}`, detail: row.subject });
    if (row.filedBy) closing.undoFiled.mutate({ threadIds: [row.threadId] }, { onSuccess: back, onError: failed("Could not undo") });
    else act.mutate({ threadId: row.threadId, action: { action: "undo" } }, { onSuccess: back, onError: failed("Could not bring it back") });
  };
  const now = new Date();
  const dayOf = (iso: string | null) => dayLabel(iso, now, tz);
  /** "3:12 PM" in the mailbox's zone. */
  const clockOf = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", ...(tz ? { timeZone: tz } : {}) }); };
  const today = filed.filter((r) => dayOf(r.filedAt) === "Today");
  const undoToday = () => closing.undoFiled.mutate({ threadIds: today.map((r) => r.threadId) }, {
    onSuccess: (r) => toast({ title: `${r.threadIds.length} back in their lanes` }),
    onError: failed("Could not undo"),
  });
  const canReturn = (row: InboxRow) => !closedElsewhere(row)?.deleted;

  const sel = rows.find((r) => r.threadId === selId);
  useKeys({
    j: () => step(1), arrowdown: () => step(1),
    k: () => step(-1), arrowup: () => step(-1),
    enter: () => { if (selId) nav(`/thread/${selId}`); },
    e: () => { if (tab === "suggested" && sel) file([sel.threadId], sel.subject); },
    x: () => { if (tab === "suggested" && sel) keep(sel); },
    "shift+e": () => { if (tab === "suggested" && fileable.length > 0) file(fileable.map((r) => r.threadId)); },
    // Z takes back the last action. With nothing to take back, it brings the selected thread back.
    z: () => { if (!runUndo() && tab !== "suggested" && sel && canReturn(sel)) bringBack(sel); },
  });

  const offer = tab === "suggested" && mode === "suggest" ? offerState(tally) : "none";
  const turnOn = () => {
    const before = mode ?? "suggest";
    saveSettings.mutate({ autoFile: "on" }, {
      onSuccess: () => {
        const undo = offerUndo(() => { saveSettings.mutate({ autoFile: before }); later(() => toast({ title: "Back to suggestions" })); });
        toast({ title: "Filing is on", detail: "change it in Settings", ttl: 10_000, actions: [{ label: "Undo", onClick: undo }] });
      },
    });
  };

  const options = [
    ...(hasSuggested ? [{ key: "suggested" as const, label: "Suggested", count: suggested.length }] : []),
    { key: "filed" as const, label: phone ? "Filed" : "Filed for you" },
    { key: "elsewhere" as const, label: phone ? "Elsewhere" : "Closed elsewhere" },
    { key: "done" as const, label: "Done" },
  ];
  const lead = tab === "suggested" ? (fileable.length > 0 ? "Remail would file these" : "Remail thinks these are finished, and leaves them to you")
    : tab === "filed" ? "Filed by Remail in the last week"
    : tab === "elsewhere" ? `Closed from ${mailName}`
    : "Marked done by you";

  const when = (r: InboxRow) => (tab === "suggested" ? r.lastMessageAt : tab === "filed" ? r.filedAt : r.doneAt) ?? r.lastMessageAt;
  const dayFor = (r: InboxRow) => (tab === "suggested" ? "" : dayOf(tab === "filed" ? r.filedAt : r.doneAt));
  const open = (id: string) => nav(`/thread/${id}`);
  /** A button inside a row: on a phone the row itself opens the thread, so the press must not reach it. */
  const press = (fn: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); fn(); };

  let lastDay = "";
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-screen="filed">
      <header className="flex h-11 shrink-0 items-center gap-3 border-b border-border px-3">
        <h1 className="shrink-0 text-13 font-semibold tracking-tight">Filed</h1>
        <Tabs size="sm" value={tab} onChange={setTab} options={options} className="scrollbar-none min-w-0 overflow-x-auto" />
      </header>

      {loading ? (
        <div role="status" aria-label="Loading" className="flex max-w-[60rem] flex-col py-1.5">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="mx-1.5 flex flex-col gap-2.5 px-3 py-3.5" style={{ opacity: Math.max(0.25, 1 - i * 0.14) }}>
              <div className="flex items-center gap-3"><Skeleton className="h-2.5 w-32" /><Skeleton className="h-2.5 w-[40%]" /><Skeleton className="ml-auto h-2.5 w-8" /></div>
              <Skeleton className="h-2.5 w-[38%]" />
            </div>
          ))}
        </div>
      ) : q.isError && rows.length === 0 ? (
        <LoadError what="this list" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="flex-1" />
      ) : tab === "filed" && mode === "off" && rows.length === 0 ? (
        <EmptyState icon={<Archive />} title="Filing is off." detail="Turn on suggestions and Remail lists mail that needs nothing from you.">
          <Button size="sm" className="mt-2" loading={saveSettings.isPending} onClick={() => saveSettings.mutate({ autoFile: "suggest" })}>Turn on suggestions</Button>
        </EmptyState>
      ) : (
        <div ref={listRef} role="listbox" tabIndex={0} aria-label={`${lead}. J and K to move, Enter to open.`} className="@container min-h-0 flex-1 overflow-y-auto pb-6 outline-none">
          <div className="w-full max-w-[60rem]">
            {offer === "offer" && (
              <div data-filing-offer className="mx-1.5 mt-3 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-border bg-card p-3">
                <div className="flex min-w-0 flex-1 basis-80 flex-col gap-1">
                  <p className="text-13 font-medium">You agreed with {tally.agreed} of {tally.agreed + tally.kept} suggestions. Let Remail file these on its own?</p>
                  <p className="text-xs text-muted-foreground">
                    Everything Remail files is listed here, with Undo.{" "}
                    <NeverFiledToggle open={neverOpen} onToggle={() => setNeverOpen((v) => !v)} className="max-sm:inline-block max-sm:py-1.5" />
                  </p>
                  {/* The promise, as the same short list Settings has. It opens on request. */}
                  {neverOpen && <NeverFiledList />}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => { snoozeOffer(); setTally(readTally()); }}>Keep suggesting</Button>
                  <Button size="sm" variant="primary" loading={saveSettings.isPending} onClick={turnOn}>Turn on filing</Button>
                </div>
              </div>
            )}
            {/* One lead line, on Suggested only: the other tabs are named by the tab itself and the day label. */}
            {tab === "suggested" && rows.length > 0 && (
              <div className="flex h-10 items-center gap-3 px-4.5">
                <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {lead}{offer === "learning" && <>. Remail is still learning. You kept {tally.kept} of {tally.agreed + tally.kept}.</>}
                </p>
                {fileable.length > 0 && (
                  <Button size="sm" loading={closing.file.isPending} onClick={() => file(fileable.map((r) => r.threadId))} title={fileable.length < suggested.length ? "File all (Shift E). The ones Remail leaves to you stay." : "File all (Shift E)"}>File all</Button>
                )}
              </div>
            )}
            {rows.length === 0 ? (
              <EmptyState
                icon={<Archive />}
                title={tab === "suggested" ? "Nothing to file right now." : tab === "filed" ? "Nothing filed this week." : tab === "elsewhere" ? `Nothing closed from ${mailName}.` : "Nothing marked done yet."}
                detail={tab === "suggested" ? "Remail lists mail here when it needs nothing from you."
                  : tab === "filed" ? (mode === "on" ? "What Remail files shows up here, with the reason and Undo." : "What you file from Remail's suggestions shows up here.")
                  : tab === "elsewhere" ? `Threads you answer, archive or delete in ${mailName} close here too.`
                  : "Press E on a thread and it lands here."}
              />
            ) : rows.map((r) => {
              const day = dayFor(r);
              const label = day && day !== lastDay ? day : null;
              lastDay = day;
              const count = label ? rows.filter((x) => dayFor(x) === label).length : undefined;
              const isSel = r.threadId === selId;
              const sentence = tab === "suggested" ? reasonSentence(r.autoFile, r) : closedSentence(r, mailName);
              // On Done every row was closed by the reader: the tab says so once, the rows do not repeat it.
              const reason = tab === "done" && sentence === "You marked this done." ? null : sentence;
              return (
                <div key={r.threadId}>
                  {label && (
                    <div className="flex items-center pr-3 pt-1">
                      <GroupLabel count={count} className="min-w-0 flex-1 px-4.5">{label}</GroupLabel>
                      {tab === "filed" && label === "Today" && today.length > 1 && (
                        <ConfirmButton size="sm" variant="ghost" data-undo-all confirmLabel={`Undo all ${today.length}?`} onConfirm={undoToday}>Undo all</ConfirmButton>
                      )}
                    </div>
                  )}
                  <div
                    role="option"
                    aria-selected={isSel}
                    data-thread={r.threadId}
                    onMouseDown={() => setSelected(r.threadId)}
                    onClick={() => { if (phone) open(r.threadId); }}
                    onDoubleClick={() => open(r.threadId)}
                    className={cn("group relative mx-1.5 flex cursor-default select-none items-start gap-3 rounded-md px-3 py-3 text-13 transition-colors duration-75", isSel ? "sm:bg-card-hover" : "sm:hover:bg-card-hover/60")}
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex min-w-0 items-baseline gap-x-3 @max-[720px]:flex-wrap @max-[720px]:gap-x-2">
                        <span className="w-40 shrink-0 truncate font-medium @max-[720px]:w-auto @max-[720px]:min-w-0 @max-[720px]:flex-1">{r.from.name || r.from.email}</span>
                        <button type="button" onClick={press(() => open(r.threadId))} className="min-w-0 flex-1 truncate text-left text-foreground underline-offset-2 hover:underline @max-[720px]:order-last @max-[720px]:basis-full">{r.subject}</button>
                        {(tab === "suggested" || tab === "filed") && <span data-row-lane className="shrink-0 text-11 text-muted-foreground">in {LANE_LABEL[r.lane]}</span>}
                        {/* Under Today "2h" is true. Under a Yesterday or older heading it reads wrong, so the row says the time of day it was closed.
                            Suggested has no day headings, so its rows keep "2h" and "Mon": a bare time of day would name no day. */}
                        <time className="tnum w-16 shrink-0 whitespace-nowrap text-right text-11 text-muted-foreground" dateTime={when(r)}>{dayFor(r) === "" || dayFor(r) === "Today" ? fmtRelative(when(r)) : clockOf(when(r))}</time>
                      </div>
                      {(reason || (tab === "suggested" && r.fileHold)) && (
                        <p data-reason-line data-held={tab === "suggested" && r.fileHold ? "" : undefined} className="pl-[10.75rem] text-xs text-muted-foreground @max-[720px]:pl-0">
                          {reason}
                          {tab === "suggested" && r.fileHold && <> Remail left it for you because {r.fileHold}.</>}
                        </p>
                      )}
                    </div>
                    {/* As tall as the first line: the buttons sit on that line, and a one-line row stays 44px. */}
                    <div className="-my-1 flex w-[6.5rem] shrink-0 items-center justify-end gap-1 max-sm:w-auto">
                      {tab === "suggested" ? (
                        <>
                          <Button size="sm" variant="ghost" data-keep onClick={press(() => keep(r))} title="Keep it in its lane (X)" className={cn(!(isSel || r.fileHold) && "sm:opacity-0 sm:focus-visible:opacity-100 sm:group-hover:opacity-100")}>Keep</Button>
                          <Button size="sm" data-file onClick={press(() => file([r.threadId], r.subject))} title="File (E)">File</Button>
                        </>
                      ) : canReturn(r) ? (
                        <Button size="sm" variant="ghost" data-bring-back onClick={press(() => bringBack(r))} className={cn(!isSel && "sm:opacity-0 sm:focus-visible:opacity-100 sm:group-hover:opacity-100")}>
                          {tab === "filed" ? "Undo" : "Bring back"}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

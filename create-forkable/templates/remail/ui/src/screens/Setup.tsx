import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Plus, RotateCw } from "lucide-react";
import type { ApiMailbox } from "@remail/core/api-types";
import type { ProposedGoal } from "@remail/core/onboarding";
import { api } from "@/lib/api";
import { keys, useGoals, useVips } from "@/lib/queries";
import { useMailboxEvents } from "@/lib/sse";
import { sortLine, useAnnounced, useSortState } from "@/lib/sortState";
import { useCoarsePointer } from "@/lib/onboarding";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/Button";
import { Avatar } from "@/components/ui/Avatar";
import { Kbd } from "@/components/ui/Kbd";
import { Input } from "@/components/ui/Input";
import { Skeleton } from "@/components/ui/Skeleton";

/** Enter is ignored this long after the screen opens, so a double tap on sign-in never confirms setup. */
const OPEN_GUARD_MS = 600;
const MAX_GOALS = 3;
const VIPS_TICKED = 3;

type GoalRow = { title: string; detail: string; why: string; custom?: boolean };

/**
 * Setup: one screen that runs while the first sync and sort run. VIPs are proposed from sent mail and the
 * top three are ticked; topics from the person's mail are offered, never assumed. docs/ONBOARDING.md, section 2.
 */
export function Setup({ mailbox }: { mailbox: ApiMailbox }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const touch = useCoarsePointer();
  const live = useMailboxEvents(mailbox.id);
  const sort = useSortState(mailbox, live);
  const said = useAnnounced(sort);
  const sorting = sort.kind === "reading" || sort.kind === "sorting";
  const sug = useQuery({
    queryKey: keys.suggestions(mailbox.id),
    queryFn: () => api.onboardingSuggestions(mailbox.id),
    // Topics come from the mail synced so far, so ask again while it is still arriving.
    refetchInterval: sorting ? 4000 : false,
  });
  const existingGoals = useGoals(mailbox.id).data ?? [];
  const existingVips = useVips(mailbox.id).data ?? [];

  // VIPs: ticked state per address. The top three start ticked on a fresh account; with VIPs already
  // chosen, new proposals start unticked (docs/ONBOARDING.md, "What is proposed").
  const vips = useMemo(() => {
    const have = new Set(existingVips.map((v) => v.match.toLowerCase()));
    return (sug.data?.vips ?? []).filter((v) => !have.has(v.email.toLowerCase()));
  }, [sug.data?.vips, existingVips]);
  const [vipOn, setVipOn] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (vipOn === null && sug.data) setVipOn(new Set(existingVips.length > 0 ? [] : vips.filter((v) => v.sentCount >= 2).slice(0, VIPS_TICKED).map((v) => v.email)));
  }, [sug.data, vips, vipOn, existingVips.length]);

  // Goals: rows only ever append, in the order they first appeared, and the list freezes once touched.
  const [goalRows, setGoalRows] = useState<GoalRow[]>([]);
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (touched || !sug.data) return;
    const haveTitles = new Set(existingGoals.map((g) => g.title.toLowerCase()));
    setGoalRows((rows) => {
      const shown = new Set(rows.map((r) => r.title));
      const add = sug.data.goals.filter((g: ProposedGoal) => !shown.has(g.title) && !haveTitles.has(g.title.toLowerCase()));
      return add.length ? [...rows, ...add.map((g) => ({ title: g.title, detail: g.detail, why: g.why }))] : rows;
    });
  }, [sug.data, touched, existingGoals]);
  const [goalOn, setGoalOn] = useState<string[]>([]); // titles, in the order ticked
  const room = MAX_GOALS - existingGoals.length - goalOn.length;

  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState<"start" | "skip" | null>(null);
  const [retrying, setRetrying] = useState(false);
  const opened = useRef(Date.now());
  const list = useRef<HTMLDivElement>(null);

  const toggleVip = (email: string) => { setTouched(true); setVipOn((s) => { const n = new Set(s ?? []); if (n.has(email)) n.delete(email); else n.add(email); return n; }); };
  const toggleGoal = (title: string) => {
    setTouched(true);
    setGoalOn((on) => {
      if (on.includes(title)) return on.filter((t) => t !== title);
      if (MAX_GOALS - existingGoals.length - on.length <= 0) { toast({ title: "Three is plenty to start", detail: "Add more in Settings, Goals." }); return on; }
      return [...on, title];
    });
  };
  const addGoal = () => {
    const title = draft.trim();
    if (!title) return;
    if (room <= 0) { toast({ title: "Three is plenty to start", detail: "Add more in Settings, Goals." }); return; }
    setTouched(true);
    if (!goalRows.some((r) => r.title === title)) setGoalRows((rows) => [...rows, { title, detail: "", why: "Your own", custom: true }]);
    setGoalOn((on) => (on.includes(title) ? on : [...on, title]));
    setDraft("");
    setAdding(false);
    setTimeout(() => focusRow(`goal:${title}`), 0);
  };

  const ticked = { vips: vips.filter((v) => vipOn?.has(v.email)), goals: goalOn.map((t) => goalRows.find((r) => r.title === t)!).filter(Boolean) };
  const nothing = ticked.vips.length === 0 && ticked.goals.length === 0;

  const finish = async (skip: boolean) => {
    if (saving) return;
    setSaving(skip ? "skip" : "start");
    try {
      const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; } })();
      await api.onboardingSetup(mailbox.id, skip
        ? { vips: [], goals: [], timezone: tz }
        : { vips: ticked.vips.map((v) => ({ name: v.name, email: v.email })), goals: ticked.goals.map((g) => ({ title: g.title, detail: g.detail })), timezone: tz });
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.me }),
        qc.invalidateQueries({ queryKey: keys.goals(mailbox.id) }),
        qc.invalidateQueries({ queryKey: keys.vips(mailbox.id) }),
        qc.invalidateQueries({ queryKey: keys.inboxAll(mailbox.id) }),
      ]);
      nav("/next", { replace: true });
    } catch (e) {
      toast({ title: "Setup did not save", detail: (e as Error).message, tone: "destructive" });
      setSaving(null);
    }
  };
  const retry = async () => {
    setRetrying(true);
    try { await api.sync(mailbox.id); } catch (e) { toast({ title: "Still could not read your mail", detail: (e as Error).message, tone: "destructive" }); }
    finally { setRetrying(false); }
  };

  // The rows, as one list for J and K (roving focus): the checkboxes in order, then Add your own.
  const rowIds = [...vips.map((v) => `vip:${v.email}`), ...goalRows.map((g) => `goal:${g.title}`), "add"];
  const [focusId, setFocusId] = useState<string | null>(null);
  const tabbable = focusId && rowIds.includes(focusId) ? focusId : rowIds[0] ?? null;
  const focusRow = (id: string) => {
    setFocusId(id);
    list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)?.focus();
  };
  // Focus starts on the first row once there is one.
  const focusedOnce = useRef(false);
  useEffect(() => {
    // On a touch screen a focused row only draws a ring nobody asked for.
    if (focusedOnce.current || !sug.data || adding || touch) return;
    const first = rowIds[0];
    if (first && first !== "add") { focusedOnce.current = true; focusRow(first); }
  }, [sug.data, rowIds.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement;
    const inField = t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && (t as HTMLInputElement).type !== "checkbox");
    if (inField) {
      if (e.key === "Escape") { e.preventDefault(); setAdding(false); setDraft(""); setTimeout(() => focusRow("add"), 0); }
      return;
    }
    const at = rowIds.indexOf(t.dataset.row ?? "");
    const move = (d: number) => { e.preventDefault(); const i = Math.max(0, Math.min(rowIds.length - 1, (at < 0 ? -1 : at) + d)); focusRow(rowIds[i]!); };
    switch (e.key) {
      case "j": case "J": case "ArrowDown": move(1); return;
      case "k": case "K": case "ArrowUp": move(-1); return;
      case "x": case "X":
        if (at >= 0 && rowIds[at] !== "add") { e.preventDefault(); (t as HTMLInputElement).click(); }
        return;
      case "a": case "A": e.preventDefault(); setAdding(true); return;
      case "Escape": e.preventDefault(); void finish(true); return;
      case "Enter":
        // Enter on a button presses that button. Anywhere else it starts, once the screen has been up a moment.
        if (t.tagName === "BUTTON" || t.tagName === "A") return;
        e.preventDefault();
        if (Date.now() - opened.current < OPEN_GUARD_MS) return;
        void finish(false);
        return;
    }
  };

  const summary = `${ticked.vips.length === 0 ? "No VIPs" : ticked.vips.length === 1 ? "1 VIP" : `${ticked.vips.length} VIPs`}, ${ticked.goals.length === 0 ? "no goals" : ticked.goals.length === 1 ? "1 goal" : `${ticked.goals.length} goals`}`;

  return (
    <div className="flex h-full flex-col bg-background" onKeyDown={onKeyDown}>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        <Logo size={16} />
        <span className="text-13 font-semibold tracking-tight">Remail</span>
        <span className="flex-1" />
        <span data-sort-line={sort.kind} className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {sorting && <span aria-hidden className="size-1.5 shrink-0 animate-pulse rounded-full bg-foreground/60 motion-reduce:animate-none" />}
          {sort.kind === "sorted" && <Check aria-hidden className="size-3.5 shrink-0" />}
          <span className="tnum truncate">{sortLine(sort)}</span>
          {sort.kind === "failed" && (
            <Button size="sm" variant="ghost" icon={<RotateCw />} loading={retrying} onClick={() => void retry()} data-sort-retry>Try again</Button>
          )}
        </span>
        <span className="sr-only" aria-live="polite">{said}</span>
      </header>

      <main className="flex min-h-0 flex-1 justify-center overflow-y-auto px-4 sm:px-5">
        <div ref={list} className="slide-up flex w-full max-w-[40rem] flex-col gap-6 py-8 max-sm:py-6">
          <div className="flex flex-col gap-1.5">
            <h1 className="text-xl font-semibold tracking-tight text-balance">Here's who and what matters to you</h1>
            <p className="text-13 text-muted-foreground">Remail found these in your mail. Keep what's right. Change it any time.</p>
          </div>

          <fieldset className="flex flex-col gap-2" data-setup="vips">
            <legend className="mb-2 flex flex-wrap items-baseline gap-x-2">
              <span className="label-caps">VIPs</span>
              <span className="text-xs text-muted-foreground">Their mail goes in VIPs, at the top.</span>
            </legend>
            <div className="overflow-hidden rounded-lg border border-border bg-card">
              {existingVips.slice(0, 8).map((v) => (
                <div key={v.id} className="flex min-h-12 items-center gap-3 border-b border-border px-3 py-2 last:border-b-0">
                  <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-sm border border-border-strong bg-muted text-muted-foreground"><Check className="size-3 stroke-[3]" /></span>
                  <Avatar name={v.name} size="md" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-13 font-medium">{v.name}</span>
                    <span className="truncate text-11 text-muted-foreground">Already a VIP</span>
                  </span>
                </div>
              ))}
              {sug.isPending && (
                <div className="flex flex-col gap-2 p-3" aria-busy>
                  <p className="text-xs text-muted-foreground">Reading who you write to</p>
                  {[0, 1, 2].map((i) => <Skeleton key={i} className="h-8 w-full" />)}
                </div>
              )}
              {vips.map((v) => {
                const id = `vip:${v.email}`;
                const on = !!vipOn?.has(v.email);
                return (
                  <label key={v.email} className="flex min-h-12 cursor-default items-center gap-3 border-b border-border px-3 py-2 transition-colors duration-100 last:border-b-0 hover:bg-faint has-[:focus-visible]:bg-faint has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-ring">
                    <input
                      type="checkbox"
                      className="sr-only"
                      data-row={id}
                      tabIndex={tabbable === id ? 0 : -1}
                      checked={on}
                      onFocus={() => setFocusId(id)}
                      onChange={() => toggleVip(v.email)}
                      aria-describedby={`${id}-why`}
                    />
                    <Box on={on} />
                    <Avatar name={v.name} size="md" />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
                      <span className="flex min-w-0 flex-1 items-baseline gap-1.5 max-sm:flex-col max-sm:items-start max-sm:gap-0">
                        <span className="truncate text-13 font-medium">{v.name}</span>
                        <span className="truncate text-xs text-muted-foreground">{v.email}</span>
                      </span>
                      <span id={`${id}-why`} className="shrink-0 text-11 text-muted-foreground">{v.reason}</span>
                    </span>
                  </label>
                );
              })}
              {!sug.isPending && vips.length === 0 && existingVips.length === 0 && (
                <p className="px-3 py-3 text-xs text-muted-foreground" data-setup-vips-empty>
                  {sug.data?.vipsFailed ? "Could not read your sent mail. Add VIPs any time in Settings." : "Nobody stands out in your sent mail yet. Add VIPs any time in Settings."}
                </p>
              )}
            </div>
          </fieldset>

          <fieldset className="flex flex-col gap-2" data-setup="goals">
            <legend className="mb-2 flex flex-wrap items-baseline gap-x-2">
              <span className="label-caps">Goals</span>
              <span className="text-xs text-muted-foreground">Pick up to three. Mail that moves a goal goes on top, in the order you pick them.</span>
            </legend>
            <div className="overflow-hidden rounded-lg border border-border bg-card">
              {existingGoals.map((g) => (
                <div key={g.id} className="flex min-h-12 items-center gap-3 border-b border-border px-3 py-2">
                  <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-sm border border-border-strong bg-muted text-muted-foreground"><Check className="size-3 stroke-[3]" /></span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-13 font-medium">{g.title}</span>
                    <span className="truncate text-11 text-muted-foreground">Already a goal</span>
                  </span>
                </div>
              ))}
              {goalRows.map((g) => {
                const id = `goal:${g.title}`;
                const at = goalOn.indexOf(g.title);
                const on = at >= 0;
                const full = !on && room <= 0;
                return (
                  <label key={g.title} className="fade-in flex min-h-12 cursor-default items-start gap-3 border-b border-border px-3 py-2.5 transition-colors duration-100 hover:bg-faint has-[:focus-visible]:bg-faint has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-ring">
                    <input
                      type="checkbox"
                      className="sr-only"
                      data-row={id}
                      tabIndex={tabbable === id ? 0 : -1}
                      checked={on}
                      onFocus={() => setFocusId(id)}
                      onChange={() => toggleGoal(g.title)}
                      aria-describedby={`${id}-why`}
                    />
                    <span className="mt-0.5"><Box on={on} n={on ? existingGoals.length + at + 1 : undefined} /></span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-2">
                        <span className={cn("min-w-0 flex-1 text-13 font-medium leading-snug", full && "text-muted-foreground")}>{g.title}</span>
                        <span id={`${id}-why`} className="shrink-0 text-11 text-muted-foreground">{full ? "Three is plenty to start" : g.why}</span>
                      </span>
                      {g.detail && <span className="text-xs text-muted-foreground">{g.detail}</span>}
                    </span>
                  </label>
                );
              })}
              {goalRows.length === 0 && existingGoals.length === 0 && (
                <p className="border-b border-border px-3 py-3 text-xs text-muted-foreground" data-setup-goals-empty>
                  {sorting ? "Still reading. Topics from your mail show up here." : "No clear topics in your mail yet. Write your own, or add goals later in Settings."}
                </p>
              )}
              {adding ? (
                <form className="flex items-center gap-2 px-3 py-2" onSubmit={(e) => { e.preventDefault(); addGoal(); }}>
                  <Input
                    autoFocus
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={() => { if (!draft.trim()) setAdding(false); }}
                    maxLength={120}
                    placeholder="A goal in your words, like: Renew the three biggest contracts"
                    aria-label="Your own goal"
                    className="h-8 min-w-0 flex-1"
                  />
                  <Button size="sm" type="submit" disabled={!draft.trim()} trailing={<Kbd>↵</Kbd>}>Add</Button>
                </form>
              ) : (
                <button
                  type="button"
                  data-row="add"
                  tabIndex={tabbable === "add" ? 0 : -1}
                  onFocus={() => setFocusId("add")}
                  onClick={() => setAdding(true)}
                  aria-keyshortcuts="A"
                  className="flex h-10 w-full items-center gap-3 px-3 text-left text-13 text-muted-foreground transition-colors duration-100 hover:bg-faint hover:text-foreground focus-visible:bg-faint focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <Plus className="size-4 shrink-0" /> <span className="flex-1">Add your own goal</span> <Kbd>A</Kbd>
                </button>
              )}
            </div>
          </fieldset>

          {!touch && (
            <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-11 text-muted-foreground max-sm:hidden">
              <Kbd>J</Kbd><Kbd>K</Kbd> move <span aria-hidden>·</span> <Kbd>Space</Kbd> tick <span aria-hidden>·</span> <Kbd>↵</Kbd> start
            </p>
          )}
        </div>
      </main>

      <footer className={cn("flex shrink-0 justify-center border-t border-border bg-background px-4 py-3 sm:px-5", adding && "max-sm:hidden")}>
        <div className="flex w-full max-w-[40rem] flex-wrap items-center gap-x-4 gap-y-2">
          <span className="tnum min-w-0 flex-1 text-xs text-muted-foreground max-sm:w-full max-sm:flex-none" data-setup-summary aria-live="polite">{summary}</span>
          <Button variant="ghost" onClick={() => void finish(true)} loading={saving === "skip"} disabled={!!saving} trailing={<Kbd>Esc</Kbd>} aria-keyshortcuts="Escape" data-setup-skip>Skip for now</Button>
          <Button variant="primary" onClick={() => void finish(false)} loading={saving === "start"} disabled={!!saving} trailing={<Kbd className="border-transparent bg-transparent text-current shadow-none">↵</Kbd>} aria-keyshortcuts="Enter" data-setup-start>
            {nothing ? "Start" : "Start with these"}
          </Button>
        </div>
      </footer>
    </div>
  );
}

/** The drawn checkbox. A ticked goal shows its place in the order instead of a check. */
function Box({ on, n }: { on: boolean; n?: number }) {
  return (
    <span aria-hidden className={cn(
      "flex size-4 shrink-0 items-center justify-center rounded-sm border transition-colors duration-100",
      on ? "border-foreground bg-foreground text-background" : "border-border-strong",
    )}>
      {on && (n ? <span className="tnum text-10 font-semibold leading-none">{n}</span> : <Check className="size-3 stroke-[3]" />)}
    </span>
  );
}

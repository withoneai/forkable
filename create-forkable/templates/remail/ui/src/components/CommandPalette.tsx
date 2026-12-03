import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Archive, Calendar as CalendarIcon, CornerDownLeft, Keyboard, ListChecks, Mail, MailX, MessageCircleQuestion, Moon, MoveRight, PenSquare, Pin, Plus, Settings, ShieldCheck, Sun, Video } from "lucide-react";
import type { AskResponse } from "@remail/core/api-types";
import { LANES } from "@remail/core/types";
import { useMailbox } from "@/lib/mailbox";
import { requestCompose, sendInboxCommand, useInboxTarget, useLaneState } from "@/lib/lane";
import { useAsk, useBrief, usePalette } from "@/lib/queries";
import { cn, fmtRelative, LANE_KEY, LANE_LABEL, TIER_LABEL } from "@/lib/utils";
import { Avatar } from "./ui/Avatar";
import { Keys, Kbd } from "./ui/Kbd";
import { Spinner } from "./ui/Button";
import { useExit } from "./ui/Dialog";
import { LANE_ICON } from "./laneIcons";
import { Logo } from "./Logo";

const MOVE_TO = ["vip", "goals", "reply", "other"] as const;

interface Item { id: string; group: "Actions" | "Contacts" | "Threads" | "Ask"; label: string; detail?: string; icon?: React.ReactNode; keys?: string; run: () => void; avatar?: string }

function useDebounced<T>(v: T, ms: number): T {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

export function CommandPalette({ open, onClose, onToggleTheme, onCheatsheet }: { open: boolean; onClose: () => void; onToggleTheme: () => void; onCheatsheet: () => void }) {
  const nav = useNavigate();
  const { mailboxId } = useMailbox();
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const [answer, setAnswer] = useState<AskResponse | null>(null);
  // A contact was picked: the list narrows to that person's threads until the query changes.
  const [person, setPerson] = useState<{ name: string; email: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const dq = useDebounced(q, 120);
  const isAsk = /^ask:/i.test(q.trim()) || (/\?\s*$/.test(q.trim()) && q.trim().length > 8);
  const askText = q.trim().replace(/^ask:\s*/i, "");
  const pal = usePalette(mailboxId ?? "", dq, open && !!mailboxId && dq.length > 0 && !isAsk);
  const ask = useAsk(mailboxId ?? "");
  const brief = useBrief(mailboxId ?? "");
  // The thread the keyboard is on in the inbox, if any: Pin, Move and Unsubscribe act on it.
  const target = useInboxTarget();
  // The lane on screen is not offered as a place to go.
  const { active: activeLane } = useLaneState();
  const { mounted, closing } = useExit(open);
  const nextJoinUrl = brief.data?.today.meetings.find((m) => m.joinUrl && new Date(m.end).getTime() > Date.now())?.joinUrl ?? null;

  useEffect(() => {
    if (open) { setQ(""); setI(0); setAnswer(null); setPerson(null); setTimeout(() => input.current?.focus(), 0); }
  }, [open]);
  useEffect(() => { setI(0); }, [dq]);

  const items = useMemo<Item[]>(() => {
    const ql = q.trim().toLowerCase();
    const actions: Item[] = [
      // What you can do with the thread the keyboard is on comes first.
      ...(target ? [
        { id: "pin", group: "Actions" as const, label: target.pinned ? "Unpin this thread" : "Pin this thread", keys: "P", icon: <Pin />, run: () => sendInboxCommand({ kind: "pin" }) },
        { id: "move", group: "Actions" as const, label: "Move to a lane", keys: "Shift M", icon: <MoveRight />, run: () => sendInboxCommand({ kind: "move" }) },
        // The lanes by name show once something is typed, so the resting list stays short. Never the lane it is in.
        ...(ql ? MOVE_TO.filter((lane) => lane !== target.lane).map((lane) => ({ id: `move-${lane}`, group: "Actions" as const, label: `Move to ${LANE_LABEL[lane]}`, icon: <MoveRight />, run: () => sendInboxCommand({ kind: "move", lane }) })) : []),
        { id: "handoff", group: "Actions" as const, label: "Hand off to Remail", keys: "Shift H", icon: <Logo size={14} />, run: () => sendInboxCommand({ kind: "handoff" }) },
        ...(target.canUnsubscribe ? [{ id: "unsubscribe", group: "Actions" as const, label: `Unsubscribe from ${target.sender}`, keys: "U", icon: <MailX />, run: () => sendInboxCommand({ kind: "unsubscribe" }) }] : []),
      ] : []),
      ...LANES.filter((lane) => lane !== activeLane).map((lane) => ({ id: `lane-${lane}`, group: "Actions" as const, label: `Go to ${LANE_LABEL[lane]}`, keys: `G ${LANE_KEY[lane]}`, icon: LANE_ICON[lane], run: () => nav(`/inbox/${lane}`) })),
      { id: "filed", group: "Actions", label: "Go to Filed", keys: "G F", icon: <Archive />, run: () => nav("/filed") },
      { id: "next", group: "Actions", label: "Go to Next, one decision at a time", keys: "G N", icon: <ListChecks />, run: () => nav("/next") },
      { id: "with-remail", group: "Actions", label: "Go to With Remail", keys: "G W", icon: <Logo size={14} />, run: () => nav("/with-remail") },
      { id: "brief", group: "Actions", label: "Go to Brief", keys: "G B", icon: <Sun />, run: () => nav("/brief") },
      { id: "calendar", group: "Actions", label: "Go to Calendar", keys: "G C", icon: <CalendarIcon />, run: () => nav("/calendar") },
      { id: "new-event", group: "Actions", label: "New event", icon: <Plus />, run: () => nav("/calendar?create=1") },
      { id: "compose", group: "Actions", label: "Compose", keys: "W", icon: <PenSquare />, run: () => { requestCompose(); if (!/^\/(inbox|thread|all)/.test(window.location.pathname)) nav("/inbox"); } },
      { id: "check", group: "Actions", label: "Check Remail's work", icon: <ListChecks />, run: () => nav("/check") },
      ...(nextJoinUrl ? [{ id: "join-next", group: "Actions" as const, label: "Join next meeting", icon: <Video />, run: () => window.open(nextJoinUrl, "_blank") }] : []),
      { id: "settings", group: "Actions", label: "Go to Settings", keys: "G ,", icon: <Settings />, run: () => nav("/settings") },
      { id: "access", group: "Actions", label: "Go to Access", keys: "G A", icon: <ShieldCheck />, run: () => nav("/access") },
      { id: "theme", group: "Actions", label: "Toggle dark mode", icon: <Moon />, run: onToggleTheme },
      { id: "keys", group: "Actions", label: "Keyboard shortcuts", keys: "?", icon: <Keyboard />, run: onCheatsheet },
    ];
    const out: Item[] = [];
    if (isAsk && askText) {
      out.push({ id: "ask", group: "Ask", label: `Ask your inbox: ${askText}`, icon: <MessageCircleQuestion />, keys: "Enter", run: () => { ask.mutate(askText, { onSuccess: setAnswer }); } });
      return out;
    }
    const onePerson = person && ql === person.email.toLowerCase() ? person : null;
    // A command matches when one of its words starts with what was typed: "board" finds no "Keyboard shortcuts".
    const matched = onePerson ? [] : actions.filter((a) => !ql || a.label.toLowerCase().split(/\s+/).some((w) => w.startsWith(ql)) || a.label.toLowerCase().startsWith(ql));
    const contacts: Item[] = onePerson ? [] : (pal.data?.contacts ?? []).map((c) => (
      // Picking a person lists their threads: the address is the query, the name is what the list says.
      { id: `c-${c.email}`, group: "Contacts" as const, label: c.name, detail: c.vip ? TIER_LABEL[c.vip] : c.email, avatar: c.name, run: () => { setPerson({ name: c.name, email: c.email }); setQ(c.email); setI(0); input.current?.focus(); } }
    ));
    // Mail first: a subject that starts with the query, then a word in it that does, then anywhere. The server's order holds inside each.
    const rank = (subject: string) => { const sl = subject.toLowerCase(); return !ql || sl.startsWith(ql) ? 0 : sl.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(ql)) ? 1 : 2; };
    const threads: Item[] = [...(pal.data?.threads ?? [])].map((t, n) => ({ t, n, r: rank(t.subject) })).sort((a, b) => a.r - b.r || a.n - b.n).map(({ t }) => (
      { id: `t-${t.threadId}`, group: "Threads" as const, label: t.subject, detail: `${t.from} · ${LANE_LABEL[t.lane]} · ${fmtRelative(t.lastMessageAt)}`, icon: <Mail />, run: () => nav(`/thread/${t.threadId}`) }
    ));
    // The Ask row waits for the search to answer, so Enter on a fast typist's query opens mail, never a question.
    const settled = dq === q && !pal.isFetching;
    const askAny: Item[] = ql && ql.length > 3 && !onePerson && settled ? [{ id: "ask-any", group: "Ask", label: `Ask your inbox: ${q.trim()}`, icon: <MessageCircleQuestion />, run: () => { ask.mutate(q.trim(), { onSuccess: setAnswer }); } }] : [];
    // The order here is the order on screen and the order the arrow keys walk. Searching puts mail first; at rest, commands.
    return ql ? [...threads, ...contacts, ...matched, ...askAny] : [...matched, ...contacts, ...threads, ...askAny];
  }, [q, isAsk, askText, pal.data, nav, onToggleTheme, onCheatsheet, ask, nextJoinUrl, person, target, activeLane, dq, pal.isFetching]);

  if (!mounted) return null;
  const groups = q.trim() ? (["Threads", "Contacts", "Actions", "Ask"] as const) : (["Actions", "Contacts", "Threads", "Ask"] as const);
  const sel = items[i];

  return (
    <div className={cn("fixed inset-0 z-50 flex items-start justify-center bg-foreground/15 px-4 pt-[10vh] max-sm:px-2 max-sm:pt-[4vh] dark:bg-background/70", closing ? "fade-out pointer-events-none" : "fade-in")} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal={closing ? undefined : "true"} aria-label="Command palette" className={cn(closing ? "pop-out" : "pop-in", "w-full max-w-[37.5rem] overflow-hidden rounded-xl border border-border bg-card shadow-float")}>
        <div className="flex h-12 items-center gap-2 border-b border-border px-4">
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search mail and people, or type a command"
            aria-label="Command"
            className="h-full flex-1 bg-transparent text-13 outline-none placeholder:text-muted-foreground"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { setI((v) => Math.min(items.length - 1, v + 1)); e.preventDefault(); }
              else if (e.key === "ArrowUp") { setI((v) => Math.max(0, v - 1)); e.preventDefault(); }
              else if (e.key === "Enter") { e.preventDefault(); if (sel) { sel.run(); if (sel.group !== "Ask" && sel.group !== "Contacts") onClose(); } }
              else if (e.key === "Escape") { e.preventDefault(); if (answer) setAnswer(null); else onClose(); }
            }}
          />
        </div>

        {answer ? (
          <div className="fade-in flex flex-col gap-3 p-4">
            <p className="text-13">{answer.answer}</p>
            {answer.citations.length > 0 && (
              <div className="flex flex-col gap-1">
                <p className="label-caps">From these threads</p>
                {answer.citations.map((c) => (
                  <button key={c.threadId} type="button" onClick={() => { nav(`/thread/${c.threadId}`); onClose(); }} className="flex flex-col gap-0.5 rounded-md border border-border bg-faint px-3 py-2 text-left transition-colors hover:bg-card-hover">
                    <span className="flex items-center justify-between gap-3 text-xs"><span className="font-medium">{c.subject}</span><span className="text-muted-foreground">{c.from} · {fmtRelative(c.date)}</span></span>
                    <span className="truncate text-xs text-muted-foreground">“{c.quote}”</span>
                  </button>
                ))}
              </div>
            )}
            <p className="text-11 text-muted-foreground">Answered from the threads above and nothing else.</p>
          </div>
        ) : ask.isPending ? (
          <div className="flex items-center gap-2 p-4 text-13 text-muted-foreground"><Spinner /> Reading your mail…</div>
        ) : (
          <div className="max-h-[52vh] overflow-y-auto p-1.5" role="listbox">
            {items.length === 0 && <p className="px-3 py-6 text-center text-13 text-muted-foreground">Nothing matches.</p>}
            {groups.map((g) => {
              const rows = items.filter((it) => it.group === g);
              if (!rows.length) return null;
              return (
                <div key={g} className="mb-1">
                  <p className="label-caps px-2 pb-1 pt-2">{g === "Ask" ? "Ask your inbox" : g === "Threads" && person && q.trim().toLowerCase() === person.email.toLowerCase() ? `Threads with ${person.name}` : g}</p>
                  {rows.map((it) => {
                    const idx = items.indexOf(it);
                    const active = idx === i;
                    return (
                      <button
                        key={it.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onMouseEnter={() => setI(idx)}
                        onClick={() => { it.run(); if (it.group !== "Ask" && it.group !== "Contacts") onClose(); }}
                        className={cn("flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-13 transition-colors duration-75", active ? "bg-muted" : "")}
                      >
                        {it.avatar ? <Avatar name={it.avatar} size="sm" /> : it.icon ? <span className="flex size-5 items-center justify-center text-muted-foreground [&>svg]:size-3.5 [&>svg]:stroke-[1.75]">{it.icon}</span> : <span className="size-5" />}
                        <span className="truncate">{it.label}</span>
                        {it.detail && <span className="truncate text-xs text-muted-foreground">{it.detail}</span>}
                        <span className="ml-auto shrink-0">{it.keys ? <Keys combo={it.keys} /> : active ? <CornerDownLeft className="size-3 text-muted-foreground" /> : null}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
        <div className="flex h-8 items-center gap-3 border-t border-border bg-faint px-4 text-11 text-muted-foreground max-sm:hidden">
          <span className="ml-auto flex shrink-0 items-center gap-1.5"><Kbd>Esc</Kbd> Close</span>
        </div>
      </div>
    </div>
  );
}

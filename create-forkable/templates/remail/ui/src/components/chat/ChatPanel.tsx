import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Plus, X } from "lucide-react";
import type { ChatContextInput } from "@remail/core/api-types";
import type { ChatBlocks } from "@remail/core/types";
import type { Lane } from "@remail/core/types";
import {
  keys, useChat, useChats, useCreateChat, useEngines, useGoals, useInbox, useThread, useVips,
} from "@/lib/queries";
import { streamChatMessage } from "@/lib/chatStream";
import { toast } from "@/lib/toast";
import { useOnboarding } from "@/lib/onboarding";
import { cn, LANE_LABEL, MOD } from "@/lib/utils";
import type { ChatRouteContext } from "@/lib/chatPanel";
import { useLaneState } from "@/lib/lane";
import { LoadError } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { Skeleton } from "@/components/ui/Skeleton";
import { Menu } from "@/components/ui/Menu";
import { Composer } from "./Composer";
import type { EngineChoice } from "./ModelPicker";
import { MessageList } from "./Messages";

const MIN_WIDTH = 280;
const MAX_WIDTH = 420;

export function engineStorageKey(mailboxId: string) { return `remail.chat.engine.${mailboxId}`; }
export function readEngine(mailboxId: string): EngineChoice | null {
  try {
    const raw = localStorage.getItem(engineStorageKey(mailboxId));
    return raw ? (JSON.parse(raw) as EngineChoice) : null;
  } catch {
    return null;
  }
}

export function ChatPanel({ mailboxId, width, onWidthChange, onClose, route, focusRef, overlay = false }: {
  overlay?: boolean;
  mailboxId: string;
  width: number;
  onWidthChange: (w: number) => void;
  onClose: () => void;
  route: ChatRouteContext;
  focusRef: React.RefObject<(() => void) | null>;
}) {
  const nav = useNavigate();
  const qc = useQueryClient();

  const chatsQ = useChats(mailboxId);
  const [chatId, setChatId] = useState<string | null>(() => {
    try { return localStorage.getItem(`remail.chat.current.${mailboxId}`); } catch { return null; }
  });
  const pickChat = (id: string | null) => {
    setChatId(id);
    try { if (id) localStorage.setItem(`remail.chat.current.${mailboxId}`, id); else localStorage.removeItem(`remail.chat.current.${mailboxId}`); } catch { /* ignore */ }
  };
  const createChat = useCreateChat(mailboxId);
  useEffect(() => {
    if (!chatsQ.data) return;
    if (chatId && chatsQ.data.some((c) => c.id === chatId)) return;
    if (chatsQ.data.length > 0) { pickChat(chatsQ.data[0]!.id); return; }
    if (!createChat.isPending) createChat.mutate(undefined, { onSuccess: (c) => pickChat(c.id) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatsQ.data, chatId]);
  const chatQ = useChat(mailboxId, chatId);

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [dropped, setDropped] = useState(false);
  const routeKey = route.kind === "thread" ? route.threadId : route.kind === "lane" ? route.lane : route.place;
  useEffect(() => setDropped(false), [routeKey]);
  const laneState = useLaneState();
  // Dropping the thread answers about the whole inbox, not whichever lane was visited last.
  void laneState;
  const effectiveRoute: ChatRouteContext = dropped ? { kind: "inbox", place: "the inbox" } : route;

  const threadQ = useThread(mailboxId, effectiveRoute.kind === "thread" ? effectiveRoute.threadId : null);
  const inboxQ = useInbox(mailboxId, effectiveRoute.kind === "lane" ? effectiveRoute.lane : "vip");
  const goalsQ = useGoals(mailboxId);
  const vipsQ = useVips(mailboxId);

  const contextInput = useMemo<ChatContextInput>(() => {
    const goals = (goalsQ.data ?? []).filter((g) => !g.paused).map((g) => ({ id: g.id, title: g.title }));
    const vips = (vipsQ.data ?? []).map((v) => ({ id: v.id, name: v.name }));
    if (effectiveRoute.kind === "thread") {
      const d = threadQ.data;
      if (!d) return { route: effectiveRoute, goals, vips };
      return {
        route: effectiveRoute,
        goals,
        vips,
        thread: {
          subject: d.thread.subject,
          participants: d.thread.participants,
          messages: d.messages.slice(-6).map((m) => ({ from: m.isFromMe ? "me" : `${m.from.name} <${m.from.email}>`, date: m.date, body: m.body })),
          why: d.why,
          draft: d.draft && d.draft.status !== "sent" && d.draft.status !== "discarded" ? d.draft.body : null,
        },
      };
    }
    if (effectiveRoute.kind === "inbox") return { route: effectiveRoute, goals, vips };
    const rows = inboxQ.data?.rows ?? [];
    return {
      route: effectiveRoute,
      goals,
      vips,
      laneRows: rows.slice(0, 20).map((r) => ({ threadId: r.threadId, subject: r.subject, from: r.from.name || r.from.email, summary: r.summary })),
    };
  }, [effectiveRoute, threadQ.data, inboxQ.data, goalsQ.data, vipsQ.data]);

  const [value, setValue] = useState("");
  const [pendingUser, setPendingUser] = useState<string | null>(null);
  const [streaming, setStreaming] = useState<{ text: string; blocks: ChatBlocks } | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const [engineValue, setEngineValueState] = useState<EngineChoice | null>(() => readEngine(mailboxId));
  const setEngineValue = (v: EngineChoice | null) => {
    setEngineValueState(v);
    try { if (v) localStorage.setItem(engineStorageKey(mailboxId), JSON.stringify(v)); else localStorage.removeItem(engineStorageKey(mailboxId)); } catch { /* ignore */ }
  };
  const enginesQ = useEngines();

  const scrollerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scrollerRef.current?.scrollTo({ top: scrollerRef.current.scrollHeight });
  }, [chatQ.data?.messages.length, streaming?.text, pendingUser]);

  const { mark: markAsk } = useOnboarding();
  const send = (text: string) => {
    const content = text.trim();
    if (!content || isStreaming || !chatId) return;
    setValue("");
    setPendingUser(content);
    setStreaming({ text: "", blocks: {} });
    setIsStreaming(true);
    const controller = new AbortController();
    abortRef.current = controller;
    void streamChatMessage(
      mailboxId,
      chatId,
      { content, context: contextInput, engine: engineValue ?? undefined },
      (ev) => {
        if (ev.type === "delta") {
          setStreaming((s) => (s ? { ...s, text: s.text + ev.text } : s));
        } else if (ev.type === "blocks") {
          setStreaming((s) => (s ? { ...s, blocks: { proposals: ev.proposals, citations: ev.citations } } : s));
        } else if (ev.type === "done") {
          markAsk({ done: "ask" });
          setIsStreaming(false);
          setPendingUser(null);
          setStreaming(null);
          qc.invalidateQueries({ queryKey: keys.chat(mailboxId, chatId) });
          qc.invalidateQueries({ queryKey: keys.chats(mailboxId) });
        } else if (ev.type === "error") {
          setIsStreaming(false);
          setStreaming(null);
          toast({ title: "The assistant did not answer", detail: ev.message, tone: "destructive" });
        }
      },
      controller.signal,
    );
  };
  const stop = () => {
    abortRef.current?.abort();
    setIsStreaming(false);
  };

  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const onHandleDown = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = { startX: e.clientX, startWidth: width };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onHandleMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    onWidthChange(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(d.startWidth + (d.startX - e.clientX)))));
  };
  const onHandleUp = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const title = chatQ.data?.chat.title ?? "Assistant";
  return (
    <aside
      style={overlay ? undefined : { width }}
      className={cn(
        "flex h-full shrink-0 flex-col overflow-hidden border-l border-border bg-card",
        overlay ? "slide-in-right fixed inset-y-0 right-0 z-40 w-full max-w-[26.25rem] shadow-float max-sm:border-l-0" : "relative",
      )}
      aria-label="Inbox assistant"
    >
      {!overlay && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="Resize the assistant"
          aria-valuemin={MIN_WIDTH}
          aria-valuemax={MAX_WIDTH}
          aria-valuenow={width}
          onPointerDown={onHandleDown}
          onPointerMove={onHandleMove}
          onPointerUp={onHandleUp}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 40 : 16;
            if (e.key === "ArrowLeft") { e.preventDefault(); onWidthChange(Math.min(MAX_WIDTH, width + step)); }
            else if (e.key === "ArrowRight") { e.preventDefault(); onWidthChange(Math.max(MIN_WIDTH, width - step)); }
          }}
          className="group absolute inset-y-0 left-0 z-10 w-2 -translate-x-1/2 cursor-col-resize touch-none outline-none"
        >
          <div className="mx-auto h-full w-0.5 bg-transparent transition-colors group-hover:bg-foreground/20 group-focus-visible:bg-ring group-active:bg-foreground/30" />
        </div>
      )}

      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border px-2">
        <Menu
          open={switcherOpen}
          onClose={() => setSwitcherOpen(false)}
          rootClassName="min-w-0 flex-1"
          className="w-64 max-w-[calc(100vw-1rem)]"
          items={(chatsQ.data ?? []).map((c) => ({ key: c.id, label: c.title, onSelect: () => pickChat(c.id) }))}
          anchor={
            <button
              type="button"
              onClick={() => setSwitcherOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={switcherOpen}
              aria-label={`Chat: ${title}. Switch chats`}
              title={title}
              className="flex h-7 min-w-0 max-w-full items-center gap-1 rounded-md px-1.5 text-left text-13 font-semibold transition-colors hover:bg-card-hover"
            >
              <span className="min-w-0 flex-1 truncate">{title}</span>
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
            </button>
          }
        />
        <IconButton label="New chat" size="sm" className="shrink-0" onClick={() => createChat.mutate(undefined, { onSuccess: (c) => pickChat(c.id) })}><Plus /></IconButton>
        <IconButton label="Close" hint={`${MOD}J`} size="sm" className="shrink-0" onClick={onClose}><X /></IconButton>
      </div>

      <div className="flex min-h-7 items-center gap-1.5 border-b border-border px-3 text-11 text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {effectiveRoute.kind === "thread"
            ? `Looking at this thread: ${threadQ.data?.thread.subject ?? "…"}`
            : effectiveRoute.kind === "lane" ? `Looking at ${LANE_LABEL[effectiveRoute.lane]}` : "Looking at your whole inbox"}
        </span>
        {route.kind === "thread" && !dropped && (
          <IconButton
            label="Stop using this thread"
            size="sm"
            className="-mr-1.5 size-5 shrink-0 max-sm:size-8"
            title="Answers then use your whole inbox."
            onClick={() => setDropped(true)}
          >
            <X className="size-3" />
          </IconButton>
        )}
      </div>

      <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto">
        {chatQ.isError && !chatQ.data ? (
          <LoadError what="this conversation" error={chatQ.error} onRetry={() => void chatQ.refetch()} retrying={chatQ.isFetching} className="h-full" />
        ) : chatQ.isPending ? (
          <div role="status" aria-label="Loading" className="flex flex-col gap-2.5 px-4 py-4">
            <Skeleton className="h-2.5 w-[70%]" /><Skeleton className="h-2.5 w-[55%]" /><Skeleton className="h-2.5 w-[62%]" />
          </div>
        ) : (
          <MessageList
            messages={chatQ.data?.messages ?? []}
            pendingUser={pendingUser}
            streaming={streaming}
            mailboxId={mailboxId}
            onSendMessage={send}
            onOpenThread={(threadId) => { nav(`/thread/${threadId}`); if (overlay) onClose(); }}
            starters={effectiveRoute.kind === "thread"
              ? ["Summarize this thread", "What do they want from me?", "What did I promise this week?"]
              : ["Who is waiting on me?", "Summarize this lane", "What did I promise this week?"]}
          />
        )}
      </div>

      <Composer
        value={value}
        onChange={setValue}
        onSubmit={() => send(value)}
        canSend={value.trim().length > 0 && !!chatId}
        isStreaming={isStreaming}
        onStop={stop}
        engineValue={engineValue}
        onEngineChange={setEngineValue}
        engineOptions={enginesQ.data?.options ?? []}
        enginesCurrent={enginesQ.data?.current ?? null}
        focusRef={focusRef}
      />
    </aside>
  );
}

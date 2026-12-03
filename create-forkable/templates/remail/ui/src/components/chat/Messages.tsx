import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ApiChatMessage, InboxResponse, ThreadResponse } from "@remail/core/api-types";
import type { ChatBlocks, ChatCitation, ChatProposal } from "@remail/core/types";
import { keys } from "@/lib/queries";
import { fmtRelative } from "@/lib/utils";
import { Markdown } from "./Markdown";
import { ProposalCard } from "./ProposalCard";

function Row({ role, children }: { role: "user" | "assistant" | "system"; children: ReactNode }) {
  if (role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[90%] rounded-lg bg-muted px-3 py-2">{children}</div>
      </div>
    );
  }
  return (
    <div className="flex" aria-live="polite">
      <div className="min-w-0 max-w-full flex-1">{children}</div>
    </div>
  );
}

type Source = { threadId: string; subject: string; quote?: string; from?: string; at?: string };

/**
 * Who a thread is from and when it last moved, for the rows the server did not
 * fill: an "open thread" proposal, or a citation stored before citations
 * carried `from` and `lastMessageAt`. Reads whatever the app already loaded.
 */
function useThreadMeta(mailboxId: string) {
  const qc = useQueryClient();
  return (threadId: string): { from: string; at: string } | null => {
    for (const [, data] of qc.getQueriesData<InboxResponse>({ queryKey: keys.inboxAll(mailboxId) })) {
      const row = data?.rows?.find((r) => r.threadId === threadId);
      if (row) return { from: row.from.name || row.from.email, at: row.lastMessageAt };
    }
    const t = qc.getQueryData<ThreadResponse>(keys.thread(mailboxId, threadId));
    return t ? { from: t.person.name || t.person.email, at: t.thread.lastMessageAt } : null;
  };
}

/** The threads an answer drew on: one compact list, each row opens its thread. */
function Sources({ sources, mailboxId, onOpen }: { sources: Source[]; mailboxId: string; onOpen: (threadId: string) => void }) {
  const meta = useThreadMeta(mailboxId);
  return (
    <div className="flex flex-col gap-1">
      <p className="label-caps">From these threads</p>
      <ul className="-mx-1.5 flex flex-col">
        {sources.map((s) => {
          // The server says who the thread is with and when it last moved. Older answers do not, so the cache fills in.
          const m = s.from && s.at ? { from: s.from, at: s.at } : meta(s.threadId);
          return (
            <li key={s.threadId}>
              <button
                type="button"
                onClick={() => onOpen(s.threadId)}
                title={s.quote ? `"${s.quote}"` : undefined}
                className="flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-xs transition-colors hover:bg-card-hover"
              >
                <span className="min-w-0 flex-1 truncate font-medium">{s.subject}</span>
                {m && <span className="max-w-[35%] shrink-0 truncate text-muted-foreground">{m.from}</span>}
                {m && <time dateTime={m.at} className="tnum w-7 shrink-0 text-right text-11 text-muted-foreground">{fmtRelative(m.at)}</time>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * "Open thread" is not an action that changes anything, so it never gets a
 * card. Its thread joins the source list instead, unless it is already there.
 */
function splitBlocks(blocks: ChatBlocks): { sources: Source[]; actions: ChatProposal[] } {
  const sources: Source[] = (blocks.citations ?? []).map((c: ChatCitation) => ({ threadId: c.threadId, subject: c.subject, quote: c.quote, from: c.from || undefined, at: c.lastMessageAt || undefined }));
  const actions: ChatProposal[] = [];
  for (const p of blocks.proposals ?? []) {
    if (p.kind !== "open") { actions.push(p); continue; }
    if (p.threadId && !sources.some((s) => s.threadId === p.threadId)) sources.push({ threadId: p.threadId, subject: p.label.replace(/^Open\s+/i, "") });
  }
  return { sources, actions };
}

function AssistantMessage({ content, blocks, mailboxId, onSendMessage, onOpenThread, streaming }: {
  content: string;
  blocks: ChatBlocks;
  mailboxId: string;
  onSendMessage: (text: string) => void;
  onOpenThread: (threadId: string) => void;
  streaming?: boolean;
}) {
  const { sources, actions } = splitBlocks(blocks);
  return (
    <div className="flex flex-col gap-3">
      <Markdown text={content} streaming={streaming} />
      {actions.length > 0 && (
        <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {actions.map((p, i) => (
            <ProposalCard key={i} proposal={p} mailboxId={mailboxId} onSendMessage={onSendMessage} />
          ))}
        </div>
      )}
      {sources.length > 0 && <Sources sources={sources} mailboxId={mailboxId} onOpen={onOpenThread} />}
    </div>
  );
}

export function MessageList({ messages, pendingUser, streaming, mailboxId, onSendMessage, onOpenThread, starters }: {
  messages: ApiChatMessage[];
  pendingUser: string | null;
  streaming: { text: string; blocks: ChatBlocks } | null;
  mailboxId: string;
  onSendMessage: (text: string) => void;
  onOpenThread: (threadId: string) => void;
  /** Questions to press on an empty chat. Each one is sent as typed. */
  starters: string[];
}) {
  if (messages.length === 0 && !pendingUser && !streaming) {
    return (
      <div className="flex h-full flex-col justify-end gap-3 px-3 py-3">
        <div className="flex flex-col gap-1 px-1.5">
          <p className="text-13 font-semibold">Ask about your inbox</p>
          <p className="text-xs text-muted-foreground">Remail reads the mail it already sorted. Nothing changes until you say so.</p>
        </div>
        <ul className="flex flex-col" aria-label="Try one of these">
          {starters.map((q) => (
            <li key={q}>
              <button
                type="button"
                onClick={() => onSendMessage(q)}
                className="flex h-8 w-full items-center rounded-md px-1.5 text-left text-13 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground active:bg-muted max-sm:h-10"
              >
                <span className="truncate">{q}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4 px-3 py-3">
      {messages.map((m) => (
        <Row key={m.id} role={m.role}>
          {m.role === "assistant" ? (
            <AssistantMessage content={m.content} blocks={m.blocks} mailboxId={mailboxId} onSendMessage={onSendMessage} onOpenThread={onOpenThread} />
          ) : (
            <p className="whitespace-pre-wrap text-sm leading-[1.6]">{m.content}</p>
          )}
        </Row>
      ))}
      {pendingUser && (
        <Row role="user">
          <p className="whitespace-pre-wrap text-sm leading-[1.6]">{pendingUser}</p>
        </Row>
      )}
      {streaming && (
        <Row role="assistant">
          {streaming.text ? (
            <AssistantMessage content={streaming.text} blocks={streaming.blocks} mailboxId={mailboxId} onSendMessage={onSendMessage} onOpenThread={onOpenThread} streaming />
          ) : (
            <span className="inline-flex gap-1 py-1" role="status" aria-label="Thinking">
              <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/50 [animation-delay:-0.2s]" />
              <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/50 [animation-delay:-0.1s]" />
              <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/50" />
            </span>
          )}
        </Row>
      )}
    </div>
  );
}

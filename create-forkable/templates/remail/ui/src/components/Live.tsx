import { createContext, useContext, type ReactNode } from "react";
import type { MailboxEvent } from "@remail/core/api-types";
import { useMailboxEvents, type MailboxLive } from "@/lib/sse";

const Ctx = createContext<MailboxLive | null>(null);

export function LiveProvider({ mailboxId, children, onEvent }: { mailboxId: string | null; children: ReactNode; onEvent?: (e: MailboxEvent) => void }) {
  const live = useMailboxEvents(mailboxId, onEvent);
  return <Ctx.Provider value={live}>{children}</Ctx.Provider>;
}

export function useLive(): MailboxLive {
  return useContext(Ctx) ?? { connected: false, syncing: false, progress: null, reconnectRequired: false, last: null };
}

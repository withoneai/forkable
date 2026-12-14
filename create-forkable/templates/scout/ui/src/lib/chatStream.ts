import type { ChatStep, Citation, Proposal } from "./api";

export type ChatEvent =
  | { type: "chat"; chatId: string; messageId: string }
  | { type: "title"; title: string }
  | { type: "step"; step: ChatStep }
  | { type: "answer"; text: string; citations: Citation[]; ai: string }
  | { type: "proposals"; proposals: Proposal[] }
  | { type: "followups"; items: string[] }
  | { type: "error"; message: string; needsAi?: boolean }
  | { type: "done" };

/** One chat turn over server-sent events: the steps as they happen, then the answer. */
export async function streamChat(body: unknown, on: (ev: ChatEvent) => void, signal: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/chat", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  } catch (e) {
    if ((e as Error).name !== "AbortError") on({ type: "error", message: "Scout's server didn't answer. Is it still running?" });
    on({ type: "done" });
    return;
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => null) as { error?: { message?: string } } | null;
    on({ type: "error", message: data?.error?.message ?? `The chat failed (${res.status}).` });
    on({ type: "done" });
    return;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let finished = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = chunk.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
        if (!data) continue;
        try { const ev = JSON.parse(data) as ChatEvent; if (ev.type === "done") finished = true; on(ev); } catch { /* a partial line */ }
      }
    }
  } catch (e) {
    if ((e as Error).name !== "AbortError") on({ type: "error", message: "The answer was cut off." });
  }
  if (!finished) on({ type: "done" });
}

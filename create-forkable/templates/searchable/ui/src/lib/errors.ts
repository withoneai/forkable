// One error layer (audit B-03). Every server, provider and network error a person
// can see goes through `explain` or `explainSourceError`: plain words, what to do
// next, and the raw text kept only for the Details disclosure (ErrorNote) where an
// agent or a builder can read it. Screens never render `error.message` themselves;
// `pnpm check:copy` fails when they do.
import { useSyncExternalStore } from "react";
import type { SourceError } from "@/contract/api-types";
import { ApiError } from "./api";
import { toast } from "./toast";

export interface Plain {
  /** One short sentence: what happened. */
  title: string;
  /** What to do next, in plain words. */
  detail: string;
  /** The original text, for the Details disclosure only. Never shown by default. */
  technical?: string;
  /** True when Searchable itself is not answering (stopped, crashed, restarting). */
  offline?: boolean;
  /** A next step the screen can offer as a button. */
  next?: { label: string; href: string };
}

const RESTART = "Start Searchable again with pnpm dev in its folder, or ask your agent to. Then press Retry.";

/** Text that reads like a log line, a stack or a provider payload, not a sentence written for people. */
export function looksRaw(msg: string): boolean {
  const s = msg.trim();
  if (!s) return true;
  if (s.length > 240) return true;
  return /(\b\w*Error\b:|\bat [\w$.<>]+ \(|\bECONN\w*|\bENOTFOUND\b|\bETIMEDOUT\b|[{}[\]]|\bnull\b|\bundefined\b|https?:\/\/|\b[a-z]+_[a-z0-9_]+\b|\b[a-z]+\.[a-z]+\(|\bHTTP\/|\bstatus(Text| code)?\b|Internal Server Error|Bad Gateway|Service Unavailable|Failed to fetch|Load failed|NetworkError|\.tsx?:\d+|\bstack\b|\bJSON\b)/.test(s);
}

/** True for a network failure or a proxy answer that means the server is not running. */
export function isOffline(err: unknown): boolean {
  if (err instanceof ApiError) return err.status === 0 || (/^http_5\d\d$/.test(err.code) && err.data === null);
  if (err instanceof TypeError) return /fetch|network|load failed/i.test(err.message);
  return false;
}

/** Codes whose server message we wrote ourselves for people (server/src/errors.ts, core SearchError). */
const OUR_WORDS = new Set([
  "bad_request", "invalid_fields", "invalid_query", "invalid_profile", "not_found", "conflict", "not_connected",
  "reconnect_required", "local_only", "plan_limit", "model_unavailable", "embedding_unavailable", "keyword_only",
  "forbidden", "cli_missing", "not_logged_in", "node_upgrade", "timeout", "cancelled",
]);

const FIXED: Record<string, Omit<Plain, "technical">> = {
  internal: { title: "Something went wrong in Searchable.", detail: "Try again. If it keeps happening, restart Searchable with pnpm dev." },
  upstream_error: { title: "One did not answer.", detail: "Try again in a minute. Your data is safe." },
  unauthorized: { title: "You are signed out.", detail: "Sign in with One again to keep going.", next: { label: "Sign in", href: "/start" } },
  token_expired: { title: "Your sign-in ended.", detail: "Sign in with One again to keep going.", next: { label: "Sign in", href: "/start" } },
  not_signed_in: { title: "You are signed out.", detail: "Sign in with One, or open the Acme sample.", next: { label: "Sign in", href: "/start" } },
  insufficient_scope: { title: "This sign-in cannot do that.", detail: "Sign in with One again and allow it." },
  blocked_by_grant: { title: "One did not allow that.", detail: "Searchable does not have access to do this. You can change what it may use in your One account." },
  rate_limited: { title: "Too many requests at once.", detail: "Searchable will try again by itself in a moment." },
  sample_action_live: { title: "That only works in the sample.", detail: "Open the Acme sample to try it." },
  unresolved_action: { title: "Searchable could not find how to read that tool.", detail: "Check the source in Settings, Sources, and try again." },
};

/** Turn any error into plain words. `what` names the thing that failed ("Your results"). */
export function explain(err: unknown, what?: string): Plain {
  const technical = err instanceof Error ? err.message : typeof err === "string" ? err : undefined;
  if (isOffline(err)) {
    reportOffline();
    return { title: "Searchable is not responding on this computer.", detail: RESTART, technical, offline: true };
  }
  if (err instanceof ApiError) {
    const fixed = FIXED[err.code];
    if (fixed) return { ...fixed, technical };
    if (/^http_5\d\d$/.test(err.code)) return { ...FIXED.internal!, technical };
    if (OUR_WORDS.has(err.code) && !looksRaw(err.message)) return { title: err.message, detail: nextFor(err.code), technical };
    if (err.status === 404) return { title: `${what ?? "That"} is not here any more.`, detail: "It may have been removed. Go back and try again.", technical };
    if (err.status >= 400 && err.status < 500 && !looksRaw(err.message)) return { title: err.message, detail: "", technical };
  }
  if (technical && !looksRaw(technical) && !(err instanceof TypeError)) return { title: technical, detail: "", technical };
  return { title: what ? `${what} could not be loaded.` : "Something went wrong.", detail: "Try again. If it keeps happening, restart Searchable with pnpm dev.", technical };
}

function nextFor(code: string): string {
  if (code === "reconnect_required") return "Sign in with One again to keep going.";
  if (code === "plan_limit") return "Searchable waits and tries again when your One plan allows it.";
  return "";
}

/** One line for a toast: the title, then what to do. */
export function plainLine(p: Plain): string {
  return [p.title, p.detail].filter(Boolean).join(" ");
}

/** A red toast that stays until closed, in plain words. */
export function errorToast(title: string, err: unknown): void {
  const p = explain(err);
  const same = p.title.replace(/\.$/, "") === title.replace(/\.$/, "");
  toast({ title, detail: same ? p.detail || undefined : plainLine(p), tone: "destructive", ttl: 0 });
}

// ---------- a source's last error, in the words of what the person can do ----------

export function explainSourceError(e: SourceError | null | undefined, name: string): Plain {
  const technical = e?.message;
  switch (e?.code) {
    case "unauthorized": case "token_expired": case "reconnect_required": case "insufficient_scope":
      return { title: `${name} needs you to sign in again.`, detail: `Searchable stopped reading ${name} until you do. What it already has stays searchable.`, technical, next: { label: "Sign in again", href: "#connect" } };
    case "blocked_by_grant": case "not_connected":
      return { title: `Searchable does not have access to ${name}.`, detail: `Connect ${name} in One, then Searchable reads it by itself.`, technical, next: { label: "Connect accounts", href: "#connect" } };
    case "rate_limited": case "plan_limit":
      return { title: `${name} asked Searchable to slow down.`, detail: "It tries again by itself. Nothing to do.", technical };
    case "upstream_error":
      return { title: `${name} did not answer.`, detail: "Searchable tries again on the next update. Nothing to do unless it keeps happening.", technical };
    case "invalid_profile": case "unresolved_action": case "invalid_fields":
      return { title: `Searchable could not read some of ${name}.`, detail: "Edit what it reads, or remove this source and add it again.", technical };
    default:
      if (!e) return { title: `Searchable could not read ${name}.`, detail: "It tries again on the next update." };
      if (/not in your grant|not allowed|blocked/i.test(e.message)) return { title: `Searchable does not have access to ${name}.`, detail: `Connect ${name} in One, then Searchable reads it by itself.`, technical, next: { label: "Connect accounts", href: "#connect" } };
      if (/sign in|invalid_auth|token|revoked|expired|401/i.test(e.message)) return { title: `${name} needs you to sign in again.`, detail: `Searchable stopped reading ${name} until you do.`, technical, next: { label: "Sign in again", href: "#connect" } };
      if (/rate|429|slow down/i.test(e.message)) return { title: `${name} asked Searchable to slow down.`, detail: "It tries again by itself. Nothing to do.", technical };
      return { title: `Searchable could not read ${name}.`, detail: "It tries again on the next update. If it keeps failing, open Details and send them to whoever set Searchable up.", technical };
  }
}

// ---------- is the server answering? (B-02, B-38) ----------

let offline = false;
let since = 0;
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
const onBack = new Set<() => void>();

function emit() { subs.forEach((f) => f()); }

/** Called by `explain` on a network failure: the shell shows a banner and starts checking. */
export function reportOffline(): void {
  if (offline) return;
  offline = true;
  since = Date.now();
  emit();
  if (!timer) timer = setInterval(() => void probe(), 3000);
}

async function probe(): Promise<void> {
  try {
    const r = await fetch("/api/health", { cache: "no-store" });
    if (!r.ok) return;
    const j = (await r.json().catch(() => null)) as { ok?: boolean } | null;
    if (!j?.ok) return;
  } catch { return; }
  offline = false;
  if (timer) { clearInterval(timer); timer = null; }
  emit();
  onBack.forEach((f) => f());
}

export function checkNow(): Promise<void> { return probe(); }

/** Run `fn` when the server answers again (the shell refetches everything). */
export function whenBack(fn: () => void): () => void { onBack.add(fn); return () => { onBack.delete(fn); }; }

export function useServerDown(): { down: boolean; since: number } {
  const down = useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => offline, () => offline);
  return { down, since };
}

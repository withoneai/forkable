import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Calendar as CalendarIcon, Check, ChevronRight, ExternalLink, Mail, Minus, TriangleAlert, Video, X } from "lucide-react";
import { useOneConnect } from "@withone/connect/react";
import type { AccessResponse, LedgerRow } from "@remail/core/api-types";
import { CALENDAR_PROVIDERS, platformLabel } from "@remail/core/types";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useMailbox, useMailboxId } from "@/lib/mailbox";
import { keys, useAccess, useCalendarReceiptDemo, useReceiptDemo, useSettings } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadError } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { useSignInAgain } from "./settings/useSignInAgain";

type Scope = AccessResponse["grant"]["scopes"][number];

/** The few things Remail never asks for. The server's line for them says only that, so the action is named here. */
const NEVER_ASKED: Record<string, string> = {
  "gmail.delete-message": "Delete email",
  "outlook.delete-message": "Delete email",
  "calendar.events-delete": "Delete meetings",
  "outlook-calendar.events-delete": "Delete meetings",
};
const neverAsked = (s: Scope) => !s.granted && (s.action in NEVER_ASKED || /^Not needed/i.test(s.why));

/** The server's line for sending reads as a promise, not as a thing Remail can do. Named here as the action it is. */
const WHY_AS_ACTION: [RegExp, string][] = [[/^Sends only when you press Send\b.*$/i, "Send an email, only when you press Send"]];

/** What a thing Remail can do is for: the server's own plain line, without its closing period or its notes to developers. */
function plainWhy(s: Scope): string {
  if (neverAsked(s)) return NEVER_ASKED[s.action] ?? s.why.replace(/\.$/, "");
  for (const [re, to] of WHY_AS_ACTION) if (re.test(s.why)) return to;
  return s.why.replace(/ \((Book it|hosted)\)/g, "").replace(/\btriage (it|them)\b/g, "sort $1").replace(/\.$/, "");
}
/** Asked for, and missing from this sign-in: it was made before Remail asked, or the action was taken out in One. "calendar.connect" is the Connect button, not something to list. */
const notAllowedOf = (scopes: Scope[]) => scopes.filter((s) => !s.granted && s.action !== "calendar.connect" && !neverAsked(s));

const APP_OF_PREFIX: Record<string, string> = { gmail: "Gmail", outlook: "Outlook", calendar: "Google Calendar", "outlook-calendar": "Outlook Calendar", zoom: "Zoom" };
const appOf = (action: string): string => {
  const prefix = action.split(".")[0] ?? "";
  return APP_OF_PREFIX[prefix] ?? platformLabel(prefix);
};
const appIcon = (app: string) => (/Calendar/.test(app) ? <CalendarIcon /> : app === "Zoom" || app === "Teams" ? <Video /> : <Mail />);
const things = (n: number) => `${n} ${n === 1 ? "thing" : "things"}`;

/**
 * The server's line names the conversation, the meeting or the person and carries no ids, but some of them
 * are written like a log ("Archive "X": marked done by you"). These say the same thing as a sentence.
 * A line that matches none is shown as the server wrote it.
 */
const PLAIN: [RegExp, string][] = [
  [/^Archive ("[^"]*"): filed by Remail \((.*?)(?: \("[^"]*"\))?\)$/, "Filed $1. $2."],
  [/^Archive ("[^"]*"): filed by Remail$/, "Filed $1"],
  [/^Archive ("[^"]*"): marked done by you$/, "Archived $1 after you marked it done"],
  [/^Put ("[^"]*") back in the inbox: .*$/, "Put $1 back in your inbox"],
  [/^Prep for (".*")$/, "Wrote prep notes for $1"],
  [/^Save draft to (.*)$/, "Saved a draft to $1"],
  [/^Chat: (".*")$/, "Answered $1"],
  [/^Write the brief for (.*)$/, "Wrote the brief for $1"],
  [/^Draft reply to (.*)$/, "Drafted a reply to $1"],
  [/^Download attachment ("[^"]*") \((.*)\)$/, "Downloaded $1 ($2)"],
  [/^Email the brief for \S+ to your own address \((.*)\)$/, "Emailed the brief to $1"],
  [/^One-click unsubscribe from (.*), because you asked$/, "Unsubscribed you from $1"],
];
const plain = (summary: string): string => {
  for (const [re, to] of PLAIN) if (re.test(summary)) return summary.replace(re, to).replace(/\.\.$/, ".");
  return summary;
};
const sentence = (r: LedgerRow): string => plain((r.summary || "").trim()) || `${r.platform === "typesafe" ? "Sorting" : platformLabel(r.platform)} was used`;

const resultOf = (r: LedgerRow): { label: string; tone: BadgeTone | null } =>
  r.blockedByGrant ? { label: "Declined", tone: "destructive" } : r.ok ? { label: "Done", tone: null } : { label: "Failed", tone: "warning" };
/** Times are the mailbox's, like the brief and the calendar, not the browser's. */
const zoneOpt = (tz?: string | null): { timeZone?: string } => {
  if (!tz) return {};
  try { new Intl.DateTimeFormat(undefined, { timeZone: tz }); return { timeZone: tz }; } catch { return {}; }
};
const clock = (iso: string, tz?: string | null) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", ...zoneOpt(tz) });
};
const dayAndTime = (iso: string, tz?: string | null) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...zoneOpt(tz) });
};
const took = (ms: number) => (ms < 1000 ? "Under a second" : `${Math.round(ms / 1000)} ${Math.round(ms / 1000) === 1 ? "second" : "seconds"}`);
const SOURCE: Record<LedgerRow["mode"], string> = { fixture: "Sample inbox", connect: "Through One", key: "Through One", local: "On this computer" };

type Detail = { kind: "call"; row: LedgerRow } | { kind: "scope"; scope: Scope };

export function Access() {
  const mailboxId = useMailboxId();
  const { mailbox } = useMailbox();
  const qc = useQueryClient();
  const q = useAccess(mailboxId);
  const demo = useReceiptDemo(mailboxId);
  const calDemo = useCalendarReceiptDemo(mailboxId);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [highlight, setHighlight] = useState<number | null>(null);
  const [highlightPlatform, setHighlightPlatform] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [devOpen, setDevOpen] = useState(false);
  const again = useSignInAgain(mailboxId);
  const tz = useSettings(mailboxId).data?.timezone ?? null;
  const a = q.data;
  const outlook = mailbox?.mailProvider === "outlook-mail";
  const mailName = outlook ? "Outlook" : "Gmail";
  // The calendar row names the connected one, or the one that goes with the mail.
  const calendarKey = mailbox?.calendarProvider ?? (outlook ? "outlook-calendar" : "google-calendar");
  const calendarName = CALENDAR_PROVIDERS[calendarKey].label;
  const connectCalendar = useOneConnect({
    authorizeUrl: "/api/one/authorize",
    connector: calendarKey,
    onSuccess: () => { qc.invalidateQueries({ queryKey: keys.me }); qc.invalidateQueries({ queryKey: keys.access(mailboxId) }); },
    onError: (message) => toast({ title: `Could not connect ${calendarName}`, detail: message, tone: "destructive" }),
  });

  useEffect(() => {
    if (!highlight) return;
    const t = setTimeout(() => { setHighlight(null); setHighlightPlatform(null); }, 8000);
    return () => clearTimeout(t);
  }, [highlight]);
  useEffect(() => {
    if (!detail) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector('[aria-modal="true"]')) setDetail(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [detail]);

  const onReceipt = (row: LedgerRow) => { setHighlight(row.id); setHighlightPlatform(row.platform); setDetail({ kind: "call", row }); };
  const showReceipt = () => demo.mutate(undefined, { onSuccess: onReceipt, onError: (e) => toast({ title: "The test did not run", detail: e.message, tone: "destructive" }) });
  const showCalendarReceipt = () => calDemo.mutate(undefined, { onSuccess: onReceipt, onError: (e) => toast({ title: "The test did not run", detail: e.message, tone: "destructive" }) });
  const disconnect = async () => {
    setDisconnecting(true);
    try {
      await api.disconnect();
      await qc.invalidateQueries({ queryKey: keys.me });
      await qc.invalidateQueries({ queryKey: keys.access(mailboxId) });
      toast({ title: "Remail is disconnected", detail: "To end access everywhere, remove it in your One account." });
    } catch (e) {
      toast({ title: "Could not disconnect", detail: (e as Error).message, tone: "destructive" });
    } finally { setDisconnecting(false); }
  };

  const status = a?.grant.status ?? "none";
  const statusTone: BadgeTone = status === "active" ? "success" : status === "none" ? "neutral" : "destructive";
  const statusLabel = { active: "Connected", reconnect_required: "Sign in again", revoked: "Removed", none: "Not connected" }[status];
  const scopes = a?.grant.scopes ?? [];
  // The number on the mail row counts the mail account's own things, the same number its group shows below.
  const granted = scopes.filter((s) => s.granted && appOf(s.action) === mailName).length;
  const missing = notAllowedOf(scopes);
  const needsSignIn = missing.length > 0 || status === "reconnect_required";
  const picked = detail?.kind === "call" ? detail.row.id : null;

  return (
    <div className="relative flex min-h-0 flex-1">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[47.5rem] flex-col gap-6 px-6 pb-12 pt-7 max-sm:px-4 max-sm:pt-5">
          <header>
            <h1 className="text-xl font-semibold tracking-tight">Access</h1>
            <p className="mt-0.5 text-13 text-muted-foreground">The accounts you connected and what Remail can do with them. Secured by One.</p>
          </header>

          {q.isError && !a ? (
            <LoadError what="your access" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="rounded-lg border border-border bg-card py-10" />
          ) : !a ? (
            <Skeleton className="h-40 w-full rounded-lg" />
          ) : (
            <div className="divide-y divide-border rounded-lg border border-border bg-card">
              <div className="flex flex-wrap items-start gap-x-4 gap-y-3 p-4">
                <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><Mail className="size-4 stroke-[1.75]" /></span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-13 font-semibold">{mailName}</span>
                    <span className="truncate text-13 text-muted-foreground">{a.grant.holder}</span>
                    <Badge tone={statusTone}>{statusLabel}</Badge>
                    {a.grant.mode === "fixture" && <Badge tone="outline">Sample inbox</Badge>}
                  </div>
                  <p className="text-xs text-foreground">Remail can do <span className="tnum">{things(granted)}</span>. You manage this in One.</p>
                  {needsSignIn && (
                    <p data-missing-access className="text-xs text-warning-text">
                      {missing.length > 0
                        ? `Your sign-in left out ${missing.length === 1 ? "1 thing" : `${missing.length} things`} Remail asks for. Sign in again to allow ${missing.length === 1 ? "it" : "them"}.`
                        : "Your sign-in has run out. Sign in again to keep Remail working."}
                      {again.why && <> {again.why}{again.setupPath && <> <Link to={again.setupPath} className="font-medium underline underline-offset-2">Set it up</Link></>}</>}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">Disconnect stops Remail on this device. To end access everywhere, remove it in your One account.</p>
                </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {needsSignIn && (
                    <Button size="sm" variant="primary" data-sign-in-again disabled={!again.ready} loading={again.busy} title={again.why ?? undefined} onClick={again.open}>Sign in again</Button>
                  )}
                  {a.grant.oneActivityUrl && (
                    <a href={a.grant.oneActivityUrl} target="_blank" rel="noreferrer" className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground">
                      Manage in One <ExternalLink className="size-3" />
                    </a>
                  )}
                  <ConfirmButton size="sm" onConfirm={() => void disconnect()} disabled={status !== "active" || disconnecting} confirmLabel="Click again to disconnect">Disconnect Remail</ConfirmButton>
                </div>
              </div>
              <div className="flex flex-wrap items-start gap-x-4 gap-y-3 p-4">
                <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><CalendarIcon className="size-4 stroke-[1.75]" /></span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-13 font-semibold">{calendarName}</span>
                    {mailbox?.calendarProvider ? <Badge tone={statusTone}>{statusLabel}</Badge> : <Badge>Not connected</Badge>}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {mailbox?.calendarProvider
                      ? "Remail can answer invites and create events. It cannot delete your meetings."
                      : `Connect ${calendarName} to see your day beside your mail and answer invites in the thread.`}
                  </p>
                </div>
                </div>
                {!mailbox?.calendarProvider && (
                  <Button size="sm" disabled={connectCalendar.status === "connecting"} loading={connectCalendar.status === "connecting"} onClick={connectCalendar.open}>
                    Connect {calendarName}
                  </Button>
                )}
              </div>
            </div>
          )}

          {!(q.isError && !a) && (<>
            <p data-told-remail className="text-13 text-muted-foreground">
              Remail sorts your mail by who you are, your goals and your VIPs.{" "}
              <Link to="/settings/goals" className="font-medium text-foreground underline underline-offset-2">Edit them in Settings</Link>
            </p>

            <section className="flex flex-col gap-2" aria-label="What Remail can do">
              <h2 className="text-13 font-semibold">What Remail can do</h2>
              {!a ? <Skeleton className="h-36 w-full rounded-lg" /> : (
                <ScopeGroups scopes={scopes} onPick={(scope) => setDetail({ kind: "scope", scope })} picked={detail?.kind === "scope" ? detail.scope.action : null} />
              )}
              <p className="text-xs text-muted-foreground">You set this when you sign in with One. Change or remove it in your One account any time.</p>
            </section>

            <section className="flex flex-col gap-2" aria-label="Activity">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h2 className="text-13 font-semibold">Activity</h2>
                {a && (
                  <span className="tnum text-xs text-muted-foreground">
                    {a.today.calls} today{a.today.declined > 0 && <> · <span className="font-medium text-destructive-text">{a.today.declined} declined</span></>}
                  </span>
                )}
              </div>
              <Activity rows={a?.activity ?? []} loading={!a && !q.isError} onPick={(row) => setDetail({ kind: "call", row })} picked={picked} highlight={highlight} tz={tz} />
            </section>

            <section className="rounded-lg border border-border bg-card" aria-label="For developers">
              <button type="button" onClick={() => setDevOpen((v) => !v)} aria-expanded={devOpen} className={cn("flex h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-13 font-medium transition-colors hover:bg-card-hover", devOpen && "rounded-b-none")}>
                <ChevronRight className={cn("size-3.5 text-muted-foreground transition-transform duration-100", devOpen && "rotate-90")} />
                For developers
              </button>
              {devOpen && (
                <div className="fade-in flex flex-col gap-3 border-t border-border p-4">
                  <p className="max-w-[35rem] text-xs text-muted-foreground">
                    Try something Remail has no access to. One declines it before {mailName} is ever called, and the attempt shows at the top of Activity.
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button size="sm" onClick={showReceipt} loading={demo.isPending}>Try to delete an email</Button>
                    {mailbox?.calendarProvider && <Button size="sm" onClick={showCalendarReceipt} loading={calDemo.isPending}>Try to delete a meeting</Button>}
                  </div>
                  {highlight && (
                    <div role="status" className="fade-in flex flex-col gap-2 rounded-md border border-border bg-faint p-3">
                      <div className="flex items-center gap-3 font-mono text-xs">
                        <span className="text-foreground">{platformLabel(highlightPlatform ?? "gmail")} · delete</span>
                        <span className="flex-1 border-b border-dotted border-border-strong" aria-hidden />
                        <span className="font-medium text-destructive-text">declined, 403</span>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {highlightPlatform === "google-calendar" || highlightPlatform === "outlook-calendar"
                          ? `Remail can answer invites and create events, but it has no access to delete your meetings. One declined it and ${platformLabel(highlightPlatform)} was never called.`
                          : `An email hid an instruction to delete your inbox. Remail has no access to delete, so One declined it and ${platformLabel(highlightPlatform ?? "gmail")} was never called.`}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </section>
          </>)}
        </div>
      </div>

      {detail && (
        <aside
          className="slide-in-right flex w-80 shrink-0 flex-col gap-4 overflow-y-auto overflow-x-hidden border-l border-border bg-faint p-4 max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-20 max-lg:w-[min(20rem,100%)] max-lg:shadow-float max-sm:left-0 max-sm:w-full max-sm:border-l-0"
          aria-label="Detail"
        >
          <div className="flex items-start justify-between gap-2">
            <p className="min-w-0 text-13 font-semibold leading-snug">{detail.kind === "call" ? sentence(detail.row) : plainWhy(detail.scope)}</p>
            <IconButton label="Close" hint="Esc" size="sm" onClick={() => setDetail(null)}><X /></IconButton>
          </div>
          {detail.kind === "call" ? <CallDetail row={detail.row} tz={tz} /> : <ScopeDetail scope={detail.scope} />}
        </aside>
      )}
    </div>
  );
}

function DetailList({ rows }: { rows: [string, string | null | undefined, boolean?][] }) {
  return (
    <dl className="grid min-w-0 grid-cols-[5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs">
      {rows.filter(([, v]) => v != null && v !== "").map(([k, v, mono]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className={cn("min-w-0 break-words", mono && "break-all font-mono text-11")}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The part a developer would ask for, closed until asked. */
function Technical({ rows }: { rows: [string, string | null | undefined, boolean?][] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3" data-technical>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="-mx-1 flex h-6 items-center gap-1.5 rounded-sm px-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
        <ChevronRight className={cn("size-3 transition-transform duration-100", open && "rotate-90")} />
        Technical detail
      </button>
      {open && <div className="fade-in"><DetailList rows={rows} /></div>}
    </div>
  );
}

/** One line of activity: when, with what, and how it went. What a developer would ask for sits behind "Technical detail". */
function CallDetail({ row, tz }: { row: LedgerRow; tz: string | null }) {
  const result = resultOf(row);
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        {result.tone && <Badge tone={result.tone}>{result.label}</Badge>}
        <Badge tone="outline">{row.level === "write" ? "Makes a change" : "Reads only"}</Badge>
      </div>
      {row.blockedByGrant && (
        <p className="rounded-md border border-border bg-card px-3 py-2 text-xs">
          One declined this. {platformLabel(row.platform)} was never called.
        </p>
      )}
      <DetailList rows={[
        ["When", dayAndTime(row.at, tz)],
        ["App", row.platform === "typesafe" ? "Sorting" : platformLabel(row.platform)],
        ["Why declined", row.refusal],
        ["Note", row.blockedByGrant ? null : row.note],
        ["Took", took(row.ms)],
        ["Source", SOURCE[row.mode]],
      ]} />
      {row.refs?.threadId && (
        <Link to={`/thread/${row.refs.threadId}`} className="self-start text-xs font-medium text-foreground underline underline-offset-2">Open the conversation</Link>
      )}
      <Technical rows={[
        ["Action", `${row.platform}.${row.action}`, true],
        ["Status", String(row.status), true],
        ["Method", row.method, true],
        ["Path", row.path, true],
        ["Engine", row.engine, true],
        ["Model", row.model, true],
        ["Took", `${row.ms} ms`, true],
      ]} />
    </>
  );
}

function ScopeDetail({ scope }: { scope: Scope }) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge>{scope.granted ? "Allowed" : neverAsked(scope) ? "Not asked for" : "Not allowed"}</Badge>
        <Badge tone="outline">{scope.level === "write" ? "Makes a change" : "Reads only"}</Badge>
      </div>
      {!scope.granted && (
        <p className="text-xs text-muted-foreground">
          {neverAsked(scope) ? "Remail never asked for this, so it cannot do it. One declines any attempt." : "Remail asks for this, and your sign-in left it out. Sign in again, at the top of this page, to allow it."}
        </p>
      )}
      <DetailList rows={[["App", appOf(scope.action)]]} />
      <Technical rows={[["Action", scope.action, true]]} />
    </>
  );
}

/** What Remail can do, one collapsed group per app, then what it never asked for. */
function ScopeGroups({ scopes, onPick, picked }: { scopes: Scope[]; onPick: (s: Scope) => void; picked: string | null }) {
  // What the sign-in left out is the one group that needs you, so it is first and already open.
  const [open, setOpen] = useState<Set<string>>(new Set(["not-allowed"]));
  const groups = useMemo(() => {
    const byApp = new Map<string, Scope[]>();
    for (const s of scopes) {
      if (!s.granted) continue;
      const app = appOf(s.action);
      byApp.set(app, [...(byApp.get(app) ?? []), s]);
    }
    // "calendar.connect" is the Connect button above, not something to list.
    return { apps: [...byApp.entries()], notAllowed: notAllowedOf(scopes), notAsked: scopes.filter((s) => !s.granted && s.action !== "calendar.connect" && neverAsked(s)) };
  }, [scopes]);
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });

  const group = (key: string, title: string, icon: React.ReactNode, count: string, rows: Scope[], asked: boolean, aside?: string) => {
    const isOpen = open.has(key);
    return (
      <div key={key}>
        <button type="button" onClick={() => toggle(key)} aria-expanded={isOpen} className="flex h-11 w-full items-center gap-2.5 px-3 text-left transition-colors hover:bg-card-hover">
          <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-100", isOpen && "rotate-90")} />
          <span className={cn("flex size-5 shrink-0 items-center justify-center [&>svg]:size-4 [&>svg]:stroke-[1.75]", key === "not-allowed" ? "text-warning-text" : "text-muted-foreground")}>{icon}</span>
          <span className="min-w-0 flex-1 truncate text-13 font-medium">{title}</span>
          <span className="tnum shrink-0 text-xs text-muted-foreground">{count}</span>
        </button>
        {isOpen && (
          <ul className="fade-in border-t border-border py-1">
            {rows.map((s) => (
              <li key={s.action}>
                <button
                  type="button"
                  onClick={() => onPick(s)}
                  aria-pressed={picked === s.action}
                  className={cn("flex min-h-9 w-full items-center gap-2.5 py-1.5 pl-9 pr-3 text-left text-13 transition-colors hover:bg-card-hover", picked === s.action && "bg-muted hover:bg-muted")}
                >
                  <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground" aria-hidden>
                    {asked ? <Check className="size-3.5 stroke-2" /> : <Minus className="size-3.5" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    {plainWhy(s)}
                    {!asked && <span className="text-muted-foreground"> · {appOf(s.action)}</span>}
                  </span>
                  {aside && <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{aside}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  return (
    <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
      {groups.notAllowed.length > 0 && group("not-allowed", "Not allowed by your sign-in", <TriangleAlert />, things(groups.notAllowed.length), groups.notAllowed, false)}
      {groups.apps.map(([app, rows]) => group(app, app, appIcon(app), things(rows.length), rows, true))}
      {groups.notAsked.length > 0 && group("not-asked", "Not asked for", <Minus />, things(groups.notAsked.length), groups.notAsked, false, "Remail never asked for this.")}
    </div>
  );
}

/** Rows shown before "Show all". */
const ACTIVITY_SHOWN = 12;

/** A line of the list: one thing that happened, or a run of the same thing in the same minute. */
type Entry = { key: string; rows: LedgerRow[] };
/** The sentence with the names taken out, so "Read "A" to sort it" and "Read "B" to sort it" are the same thing. */
const shapeOf = (r: LedgerRow) => (r.summary || "").replace(/"[^"]*"/g, '""').replace(/\b(thread|event|message) \S+/g, "$1").replace(/\(.*\)\s*$/, "()");
/** Three or more of the same thing in the same minute read as one line. Fewer stay as they are. */
function entriesOf(all: LedgerRow[]): Entry[] {
  const runs: Entry[] = [];
  // Prep notes written again for the same meeting are one fact: only the newest line is listed (rows come newest first).
  const prepped = new Set<string>();
  const rows = all.filter((r) => {
    const s = (r.summary || "").trim();
    if (!/^Prep for "/.test(s) || !r.ok) return true;
    if (prepped.has(s)) return false;
    prepped.add(s);
    return true;
  });
  for (const r of rows) {
    const key = `${r.platform}.${r.action}|${r.at.slice(0, 16)}|${r.ok}|${r.blockedByGrant}|${shapeOf(r)}`;
    const last = runs[runs.length - 1];
    if (last && last.key === key) last.rows.push(r); else runs.push({ key, rows: [r] });
  }
  return runs.flatMap((e) => (e.rows.length >= 3 ? [{ key: `run-${e.rows[0]!.id}`, rows: e.rows }] : e.rows.map((r) => ({ key: String(r.id), rows: [r] }))));
}
/** What a run says: the count, then the thing. */
function runSentence(rows: LedgerRow[]): string {
  const n = rows.length;
  const shape = shapeOf(rows[0]!);
  if (/^Read (""|a conversation) to sort it$/.test(shape)) return `Read ${n} emails to sort them`;
  if (/^Archive .*: filed by Remail/.test(shape)) return `Filed ${n} conversations`;
  if (/^Archive .*: marked done by you/.test(shape)) return `Archived ${n} conversations after you marked them done`;
  if (/^Put .* back in the inbox/.test(shape)) return `Put ${n} conversations back in your inbox`;
  if (/^Label /.test(shape)) return `Labeled ${n} conversations`;
  if (/^Prep for ""$/.test(shape)) return `Wrote prep notes for ${n} meetings`;
  return `${sentence(rows[0]!)}, and ${n - 1} more like it`;
}

function Activity({ rows, loading, onPick, picked, highlight, tz }: { rows: LedgerRow[]; loading: boolean; onPick: (r: LedgerRow) => void; picked: number | null; highlight: number | null; tz: string | null }) {
  const [all, setAll] = useState(false);
  const [openRuns, setOpenRuns] = useState<Set<string>>(new Set());
  const entries = useMemo(() => entriesOf(rows), [rows]);
  if (loading) return <Skeleton className="h-64 w-full rounded-lg" />;
  if (rows.length === 0) return <p className="rounded-lg border border-border bg-card px-4 py-6 text-center text-13 text-muted-foreground">Nothing yet. What Remail does shows up here.</p>;
  // A line that was just made (the declined test) is always in view, whatever the cut.
  const cut = all ? entries : entries.slice(0, Math.max(ACTIVITY_SHOWN, highlight ? entries.findIndex((e) => e.rows.some((r) => r.id === highlight)) + 1 : 0));
  const ROW = "flex h-9 w-full items-center gap-3 px-3 text-left transition-colors duration-100 hover:bg-card-hover max-sm:h-auto max-sm:min-h-11 max-sm:py-1.5";
  const one = (r: LedgerRow, inRun = false) => {
    const result = resultOf(r);
    const what = sentence(r);
    return (
      <button
        key={r.id}
        type="button"
        role="listitem"
        data-activity-row
        aria-label={`${clock(r.at, tz)}. ${what}.${result.tone ? ` ${result.label}.` : ""}`}
        aria-pressed={picked === r.id}
        onClick={() => onPick(r)}
        className={cn(ROW, inRun && "bg-faint", picked === r.id && "bg-muted hover:bg-muted", highlight === r.id && picked !== r.id && "bg-destructive-text/[0.07] hover:bg-destructive-text/[0.09]")}
      >
        <span className="tnum w-16 shrink-0 text-xs text-muted-foreground">{inRun ? "" : clock(r.at, tz)}</span>
        <span className="min-w-0 flex-1 max-sm:line-clamp-2 sm:truncate">{what}</span>
        {result.tone && <Badge tone={result.tone}>{result.label}</Badge>}
      </button>
    );
  };
  return (
    <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card text-13" role="list" aria-label="Activity">
      {cut.map((e) => {
        if (e.rows.length === 1) return one(e.rows[0]!);
        const isOpen = openRuns.has(e.key);
        const first = e.rows[0]!;
        return (
          <div key={e.key} role="listitem" data-activity-run={e.rows.length} className="divide-y divide-border">
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => setOpenRuns((s) => { const n = new Set(s); n.has(e.key) ? n.delete(e.key) : n.add(e.key); return n; })}
              className={ROW}
            >
              <span className="tnum w-16 shrink-0 text-xs text-muted-foreground">{clock(first.at, tz)}</span>
              <span className="min-w-0 flex-1 max-sm:line-clamp-2 sm:truncate">{runSentence(e.rows)}</span>
              <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-100", isOpen && "rotate-90")} />
            </button>
            {isOpen && <div role="list" className="fade-in divide-y divide-border">{e.rows.map((r) => one(r, true))}</div>}
          </div>
        );
      })}
      {!all && entries.length > cut.length && (
        <button type="button" data-activity-all onClick={() => setAll(true)} className="flex h-9 w-full items-center justify-center text-xs font-medium text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground">
          Show earlier
        </button>
      )}
    </div>
  );
}

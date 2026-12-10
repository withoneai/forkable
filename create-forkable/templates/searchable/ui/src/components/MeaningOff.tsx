// Search by meaning needs an AI that reads text (OpenAI unless Settings picks another).
// When Searchable cannot use it, one card shows what it would find (the same search,
// by words and by meaning) and offers one button: it opens One's Connect on that app,
// so adding it is a click, not a hunt.
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, Search, ShieldCheck, X } from "lucide-react";
import type { EmbedderStatus } from "@/contract/api-types";
import { useConnectMore } from "@/lib/connectMore";
import { useSources } from "@/lib/queries";
import { cn, platformName } from "@/lib/utils";
import { COPY } from "@/lib/copy";
import { Button } from "@/components/ui/Button";
import { SourceLogo } from "@/components/SourceLogo";

/** True when search by meaning is off for a reason the person can fix (not the sample, not the database). */
export function meaningIsOff(s: EmbedderStatus | null | undefined): s is EmbedderStatus {
  return !!s && !s.semantic && (s.reason === "not_in_grant" || s.reason === "error");
}

function useMeaningOff(status: EmbedderStatus) {
  const platform = status.platform ?? "openai";
  const name = platformName(platform);
  // after One says yes, look again every few seconds for a minute: the card goes away once a search by meaning works
  const [checking, setChecking] = useState(false);
  const qc = useQueryClient();
  const live = useSources({ poll: checking ? 3000 : false }).data?.semantic;
  useEffect(() => { if (!checking) return; const t = setTimeout(() => setChecking(false), 60_000); return () => clearTimeout(t); }, [checking]);
  // it works: refresh the open search too, so its bar goes as well
  useEffect(() => { if (checking && live?.semantic) { setChecking(false); void qc.invalidateQueries(); } }, [checking, live?.semantic, qc]);
  const connect = useConnectMore({ openApp: platform, onSignedIn: () => setChecking(true), toast: { title: COPY.meaningConnected(name), detail: COPY.meaningConnectedDetail } });
  const broken = status.reason === "error";
  return {
    platform, name, broken,
    title: broken ? COPY.meaningNotAnswering(name) : COPY.meaningTurnOn,
    body: broken ? COPY.meaningNotAnsweringBody : COPY.meaningConnectBody(name),
    button: broken
      ? <Button size="sm" onClick={() => window.open("https://app.withone.ai/connections", "_blank", "noopener")}>{COPY.manageInOne}</Button>
      : <Button size="sm" variant="primary" loading={connect.open || checking} trailing={connect.open || checking ? undefined : <ArrowRight className="size-3.5" />} onClick={connect.start} data-testid="meaning-connect">{connect.open ? COPY.meaningWaitingForOne : checking ? COPY.meaningTurningOn : COPY.meaningConnect(name)}</Button>,
  };
}

/** The same search, matched by words and by meaning: what connecting buys, at a glance. */
function Example() {
  return (
    <div aria-hidden className="overflow-hidden rounded-md border border-border bg-faint text-xs">
      <div className="flex h-8 items-center gap-2 border-b border-border px-3 text-muted-foreground">
        <Search className="size-3.5 shrink-0" />
        <span className="text-foreground">{COPY.meaningExampleQuery}</span>
      </div>
      <div className="grid grid-cols-[88px_1fr] items-center gap-x-3 gap-y-2 px-3 py-2.5">
        <span className="text-11 text-muted-foreground">{COPY.wordsOnly}</span>
        <span className="text-muted-foreground">{COPY.meaningExampleNone}</span>
        <span className="flex items-center gap-1 text-11 font-medium text-success-text"><Check className="size-3" />{COPY.meaningByMeaning}</span>
        <span className="flex min-w-0 items-center gap-1.5">
          <SourceLogo platform="gmail" size={14} />
          <span className="shrink-0 font-medium">{COPY.meaningExampleTitle}</span>
          <span className="min-w-0 truncate text-muted-foreground">{COPY.meaningExampleSnippet}</span>
        </span>
      </div>
    </div>
  );
}

/** A "Not now" that lasts a week, so the home page does not nag. */
const HIDE_MS = 7 * 86_400_000;
function useHiddenFor(key: string | undefined) {
  const [hidden, setHidden] = useState(() => !!key && Number(localStorage.getItem(key) ?? 0) > Date.now());
  return [hidden, () => { if (key) localStorage.setItem(key, String(Date.now() + HIDE_MS)); setHidden(true); }] as const;
}

/** The card: home, Settings and Sources. `hideKey` lets the person put it away for a week. */
export function MeaningOffCard({ status, className, hideKey }: { status: EmbedderStatus; className?: string; hideKey?: string }) {
  const m = useMeaningOff(status);
  const [hidden, hide] = useHiddenFor(hideKey ? `search.meaningcard.${hideKey}` : undefined);
  if (hidden) return null;
  return (
    <div role="status" data-testid="meaning-off" data-reason={status.reason} className={cn("slide-up flex flex-col gap-3 rounded-lg border border-border bg-card p-4", className)}>
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-md border border-border bg-faint"><SourceLogo platform={m.platform} size={18} /></span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-13 font-semibold">{m.title}</p>
          <p className="text-xs text-muted-foreground">{m.body}</p>
        </div>
        {hideKey && <button type="button" aria-label={COPY.notNow} title={COPY.notNow} className="-mr-1 -mt-1 grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-card-hover hover:text-foreground" onClick={hide}><X className="size-3.5" /></button>}
      </div>
      {!m.broken && <Example />}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {m.button}
        {!m.broken && <span className="flex items-center gap-1.5 text-11 text-muted-foreground"><ShieldCheck className="size-3.5" />{COPY.meaningFoot(m.name)}</span>}
      </div>
    </div>
  );
}

/** The thin bar over results: once per session, dismissible. */
export function MeaningOffBar({ status }: { status: EmbedderStatus }) {
  const key = `search.sembanner.${status.reason}`;
  const [hidden, setHidden] = useState(() => sessionStorage.getItem(key) === "1");
  const m = useMeaningOff(status);
  if (hidden) return null;
  return (
    <div role="status" data-testid="semantic-banner" className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-4 text-xs">
      <SourceLogo platform={m.platform} size={14} />
      <span className="min-w-0 flex-1 truncate font-medium" title={m.body}>{m.title}</span>
      {m.button}
      <button type="button" aria-label="Dismiss" className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-card-hover hover:text-foreground" onClick={() => { sessionStorage.setItem(key, "1"); setHidden(true); }}><X className="size-3.5" /></button>
    </div>
  );
}

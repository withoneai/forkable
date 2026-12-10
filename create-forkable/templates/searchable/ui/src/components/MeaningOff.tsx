// Search by meaning needs an AI that reads text (OpenAI unless Settings picks another).
// When Searchable cannot use it, one card says so in a sentence and offers one button:
// it opens One's Connect on that app, so adding it is a click, not a hunt.
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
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
    platform,
    title: broken ? COPY.meaningNotAnswering(name) : COPY.meaningTurnOn,
    body: broken ? COPY.meaningNotAnsweringBody : COPY.meaningConnectBody(name),
    button: broken
      ? <Button size="sm" onClick={() => window.open("https://app.withone.ai/connections", "_blank", "noopener")}>{COPY.manageInOne}</Button>
      : <Button size="sm" variant="primary" loading={connect.open || checking} onClick={connect.start} data-testid="meaning-connect">{COPY.meaningConnect(name)}</Button>,
  };
}

/** The card: home and Settings. */
export function MeaningOffCard({ status, className }: { status: EmbedderStatus; className?: string }) {
  const m = useMeaningOff(status);
  return (
    <div role="status" data-testid="meaning-off" data-reason={status.reason} className={cn("flex items-center gap-3 rounded-lg border border-border bg-card p-3", className)}>
      <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-faint"><SourceLogo platform={m.platform} size={16} /></span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-13 font-medium">{m.title}</p>
        <p className="text-xs text-muted-foreground">{m.body}</p>
      </div>
      {m.button}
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

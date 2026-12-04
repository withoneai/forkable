import { ModelPicker, type EngineChoice } from "@/components/chat/ModelPicker";
import { engineStorageKey, readEngine } from "@/components/chat/ChatPanel";
import { Link } from "react-router-dom";
import type { EngineOption, EnginesResponse } from "@remail/core/api-types";
import { useState } from "react";
import type { WriterEngine } from "@remail/core/types";
import { useMailboxId } from "@/lib/mailbox";
import { useEngines, useSettings, useSettingsMutation } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { LoadError } from "@/components/ui/EmptyState";
import { ListSkeleton } from "@/components/ui/Skeleton";
import { SectionTitle } from "./SettingsLayout";
import { VoiceCard } from "./VoiceCard";

/** Two places a writer can live. "one" and "connect" are the same thing to a reader: an AI account of their own, connected through One. */
const GROUPS: { key: "local" | "account"; title: string; hint: string }[] = [
  { key: "local", title: "On this computer", hint: "Uses an app already on this computer. It writes text only and takes no actions." },
  { key: "account", title: "With your own AI account", hint: "Uses an AI account you connect through One. Remove it any time." },
];

/**
 * What the row says under the name. The server's `detail` is already a plain line ("Installed and signed in",
 * "Connect Anthropic in One and allow Remail to use it"); the program's path and version come beside it and
 * stay in the row's tooltip.
 */
function statusLine(o: EngineOption): { text: string; badge?: { label: string; tone: BadgeTone } } {
  const detail = o.detail ? `${o.detail.replace(/\.$/, "")}.` : "";
  switch (o.status) {
    case "ready": return { text: detail || "Installed and signed in." };
    case "available": return { text: detail || "Connected through One." };
    case "signed_out": return { text: "Sign in to it, then come back.", badge: { label: "Not signed in", tone: "warning" } };
    case "missing": return { text: "Not on this computer yet.", badge: { label: "Not installed", tone: "neutral" } };
    case "unavailable": return { text: detail || "Connect it in One to use it here.", badge: { label: "Not connected", tone: "neutral" } };
    case "blocked": return { text: detail, badge: { label: "Off", tone: "neutral" } };
  }
}
const whereOf = (o: EngineOption) => [o.binPath, o.version ? `version ${o.version}` : null].filter(Boolean).join(", ") || undefined;

/** Map an option id to the settings triple the server stores. */
function toSettings(o: EngineOption): { writerEngine: WriterEngine; writerProvider: string; writerModel: string | null } {
  const provider = o.group === "local" ? o.id : o.id.replace(/^one-/, "").replace(/^connect-own$/, "anthropic");
  return { writerEngine: o.group, writerProvider: provider, writerModel: o.model ?? null };
}

export function EngineSettings() {
  const mailboxId = useMailboxId();
  const eng = useEngines();
  const settings = useSettings(mailboxId);
  const save = useSettingsMutation(mailboxId);
  const options = eng.data?.options ?? [];
  // What is writing drafts right now: the saved choice, else the one the server picked on its own.
  const s = settings.data;
  const saved = s?.writerEngine ? { engine: s.writerEngine, provider: s.writerProvider } : null;
  const inUse = saved ?? eng.data?.current ?? null;
  const current = inUse ? options.find((o) => { const t = toSettings(o); return t.writerEngine === inUse.engine && t.writerProvider === inUse.provider; }) : undefined;

  const choose = (o: EngineOption) => {
    if (o.id === current?.id) return;
    save.mutate(toSettings(o), {
      onSuccess: () => toast({ title: `Drafts now use ${o.name}` }),
      onError: (e) => toast({ title: "Could not switch", detail: e.message, tone: "destructive" }),
    });
  };

  return (
    <div className="flex flex-col gap-6">
      <VoiceCard mailboxId={mailboxId} />
      <AskEngine mailboxId={mailboxId} options={options} current={eng.data?.current ?? null} />
      <div className="flex flex-col gap-3" data-engines>
        <SectionTitle title="Who writes your drafts" hint="Pick what writes your drafts. Sorting stays the same." />
        {eng.isPending && (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">Looking for writing apps on this computer.</p>
            <ListSkeleton rows={3} />
          </div>
        )}
        {eng.isError && !eng.data && <LoadError what="the writing options" error={eng.error} onRetry={() => void eng.refetch()} retrying={eng.isFetching} className="rounded-lg border border-border bg-card py-10" />}
        {GROUPS.map((g) => {
          // An account you cannot connect here yet (Sign in with One is not set up) is not a choice, so it is not a row.
          const opts = options.filter((o) => (g.key === "local" ? o.group === "local" : o.group === "one" || (o.group === "connect" && o.status !== "unavailable")));
          if (!opts.length) return null;
          if (g.key === "local" && eng.data && !eng.data.local) return null;
          return (
            <section key={g.key} className="flex flex-col gap-1.5" aria-label={g.title}>
              <div>
                <h3 className="label-caps">{g.title}</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">{g.hint}</p>
              </div>
              <div role="radiogroup" aria-label={g.title} className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                {opts.map((o) => {
                  const usable = o.status === "ready" || o.status === "available";
                  const on = current?.id === o.id;
                  const line = statusLine(o);
                  return (
                    <div key={o.id} data-engine={o.id} className={cn("flex items-center transition-colors", usable && "hover:bg-card-hover", on && "bg-muted hover:bg-muted")}>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={on}
                        disabled={!usable}
                        title={whereOf(o)}
                        onClick={() => choose(o)}
                        className="flex min-h-11 min-w-0 flex-1 items-center gap-3 px-3 py-1.5 text-left"
                      >
                        {/* Only the radio dims on a row that cannot be picked: the words stay readable. */}
                        <span className={cn("flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors", on ? "border-foreground" : "border-border-strong", !usable && "opacity-45")} aria-hidden>
                          {on && <span className="size-2 rounded-full bg-foreground" />}
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span className="text-13 font-medium sm:truncate">{o.name}</span>
                            {line.badge && <Badge tone={line.badge.tone}>{line.badge.label}</Badge>}
                          </span>
                          <span className="text-xs text-muted-foreground sm:truncate">{line.text}</span>
                          {o.install && (o.status === "missing" || o.status === "signed_out") && <span className="truncate font-mono text-11 text-muted-foreground">{o.install}</span>}
                        </span>
                        {/* A price for something that cannot be picked yet is noise: that row ends in Connect instead. */}
                        {o.status !== "unavailable" && <span className="shrink-0 text-11 text-muted-foreground max-sm:hidden">{o.cost.replace(/^est\. /, "About ")}</span>}
                      </button>
                      {o.status === "unavailable" && (
                        <Link to="/access" className="shrink-0 py-2 pl-1 pr-3 text-xs font-medium text-foreground underline underline-offset-2">Connect</Link>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">Nothing sends until you press Send.</p>
    </div>
  );
}

/** Who answers in Ask your inbox. It lived in Ask itself; a first-time person should not have to choose there. */
function AskEngine({ mailboxId, options, current }: { mailboxId: string; options: EngineOption[]; current: EnginesResponse["current"] }) {
  const [value, setValue] = useState<EngineChoice | null>(() => readEngine(mailboxId));
  const change = (v: EngineChoice | null) => {
    setValue(v);
    try { if (v) localStorage.setItem(engineStorageKey(mailboxId), JSON.stringify(v)); else localStorage.removeItem(engineStorageKey(mailboxId)); } catch { /* ignore */ }
  };
  if (!options.length) return null;
  return (
    <div id="ask" className="flex flex-col gap-3" data-settings-ask-engine>
      <SectionTitle title="Who answers in Ask your inbox" hint="The model behind Ask. It reads your mail to answer and never sends anything." />
      <div className="flex items-center rounded-lg border border-border bg-card px-3 py-2">
        <ModelPicker value={value} onChange={change} options={options} current={current} />
      </div>
    </div>
  );
}

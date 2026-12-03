import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { EngineOption, EnginesResponse, ModelOption } from "@remail/core/api-types";
import type { WriterEngine } from "@remail/core/types";
import { cn } from "@/lib/utils";

// One quiet button in the composer that names who answers. Its menu holds both
// choices: the app that answers (one on this computer, or an account through
// One) and, under it, that app's models. A choice of `null` means "the default
// from Settings", and an empty model means that app's own default model.

export interface EngineChoice { engine: WriterEngine; provider: string; model: string }

const GROUP_LABEL: Record<"local" | "one", string> = { local: "On this computer", one: "Through One" };

export function optionIdFor(engine: WriterEngine, provider: string): string {
  return engine === "local" ? provider : `one-${provider}`;
}
function choiceFor(o: EngineOption, model = ""): EngineChoice {
  return o.group === "local" ? { engine: "local", provider: o.id, model } : { engine: "one", provider: o.id.replace(/^one-/, ""), model };
}
const usable = (o: EngineOption) => o.status === "ready" || o.status === "available";

/** Why a row cannot be picked, in plain words. The server's own detail line stays in the tooltip. */
function unusableReason(o: EngineOption): string {
  if (o.status === "signed_out") return "Not signed in";
  if (o.status === "missing") return "Not installed";
  return "Not connected";
}

/** The engine that answers the next message: the pinned one, else the server's current default. */
export function effectiveEngine(value: EngineChoice | null, options: EngineOption[], current: EnginesResponse["current"]): EngineOption | null {
  const id = value ? optionIdFor(value.engine, value.provider) : current ? optionIdFor(current.engine, current.provider) : null;
  return id ? options.find((o) => o.id === id) ?? null : null;
}

function findModel(models: ModelOption[] | undefined, id: string | undefined): ModelOption | undefined {
  if (!id) return undefined;
  return models?.find((m) => m.id === id) ?? models?.find((m) => m.id.includes(id));
}

function Item({ selected, disabled, onPick, title, children, hint }: { selected?: boolean; disabled?: boolean; onPick: () => void; title?: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={!!selected}
      disabled={disabled}
      title={title}
      onClick={onPick}
      className={cn(
        "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-xs",
        // The check marks the choice; a second fill beside the hover fill would say it twice.
        selected ? "font-medium hover:bg-card-hover" : disabled ? "cursor-default opacity-45" : "hover:bg-card-hover",
      )}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="max-w-[45%] shrink-0 truncate text-11 font-normal text-muted-foreground">{hint}</span>}
      {selected && <Check className="size-3 shrink-0" />}
    </button>
  );
}

/**
 * Who answers, and with which model. Hidden when there is nothing to choose:
 * one usable app with at most one model.
 */
export function ModelPicker({ value, onChange, options, current, disabled }: {
  value: EngineChoice | null;
  onChange: (v: EngineChoice | null) => void;
  options: EngineOption[];
  current: EnginesResponse["current"];
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey, true);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey, true); };
  }, [open]);

  const eff = effectiveEngine(value, options, current);
  const defaultOption = effectiveEngine(null, options, current);
  const choices = options.filter(usable);
  const models = eff?.models ?? [];
  if (!eff || (choices.length <= 1 && models.length <= 1)) return null;

  const pinnedModel = value?.model || "";
  const defaultModel = findModel(models, eff.model);
  const activeModel = pinnedModel ? findModel(models, pinnedModel) : defaultModel;
  const close = () => setOpen(false);

  return (
    <div ref={ref} className="relative inline-flex min-w-0">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-label={`Answers with ${eff.name}${activeModel ? `, ${activeModel.label}` : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex h-6 min-w-0 items-center gap-1 rounded-md px-1.5 text-11 font-medium text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground disabled:opacity-50"
      >
        <span className="max-w-40 truncate">{eff.name}</span>
        <ChevronDown className="size-3 shrink-0" />
      </button>
      {open && (
        <div role="menu" aria-label="Who answers" className="pop-in absolute bottom-full left-0 z-40 mb-1 max-h-[min(24rem,60vh)] w-64 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border border-border bg-card p-1 shadow-pop">
          {(["local", "one"] as const).map((g) => {
            // Only apps that can answer now. Connecting one is done in Settings, Writing.
            const rows = options.filter((o) => o.group === g && (usable(o) || o.id === eff.id));
            if (!rows.length) return null;
            return (
              <div key={g}>
                <p className="label-caps px-2 pb-1 pt-1.5">{GROUP_LABEL[g]}</p>
                {rows.map((o) => {
                  const isDefault = o.id === defaultOption?.id;
                  return (
                    <Item
                      key={o.id}
                      selected={o.id === eff.id}
                      disabled={!usable(o)}
                      title={!usable(o) ? o.detail : undefined}
                      hint={!usable(o) ? unusableReason(o) : isDefault ? "Default" : undefined}
                      // Picking the default goes back to "follow Settings", so a later change there still applies.
                      onPick={() => { onChange(isDefault ? null : choiceFor(o)); close(); }}
                    >
                      {o.name}
                    </Item>
                  );
                })}
              </div>
            );
          })}
          {models.length > 1 && (
            <div className="mt-1 border-t border-border pt-1">
              <p className="label-caps px-2 pb-1 pt-1.5">Model</p>
              {models.map((m) => {
                const isDefault = m.id === defaultModel?.id;
                return (
                  <Item
                    key={m.id}
                    selected={m.id === activeModel?.id}
                    hint={isDefault ? "Default" : m.hint}
                    // Picking a model pins the app too, so the choice survives a change of default.
                    onPick={() => { onChange(isDefault ? (value ? { ...value, model: "" } : null) : choiceFor(eff, m.id)); close(); }}
                  >
                    {m.label}
                  </Item>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

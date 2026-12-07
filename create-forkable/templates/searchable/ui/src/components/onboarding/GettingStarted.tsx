// Getting started: five steps, each ticked by doing it, dismissible. On Home under the
// search box until done or closed; a one-line "Getting started 2 of 5" in the sidebar.
import { Link, NavLink } from "react-router-dom";
import { Check, X } from "lucide-react";
import { useAgentPrompt } from "@/lib/queries";
import { dismissOnboarding, STEPS, useOnboarding, type Step } from "@/lib/onboarding";
import { cn } from "@/lib/utils";

const TEXT: Record<Step, { label: string; hint: string; to?: string; q?: string }> = {
  cross: { label: "Search across your tools", hint: "One search, results from mail, calendar and the rest together.", q: "this week" },
  person: { label: "Open a person's page", hint: "Everything about one person, from every tool, in order.", q: "people" },
  ask: { label: "Ask a question", hint: "Type a question and press Cmd Enter. Every answer links to where it came from." },
  agent: { label: "Use Searchable in your AI app", hint: "Claude, Codex or Cursor can look things up in Searchable for you.", to: "/settings/agents" },
  more: { label: "Add one more tool", hint: "The more Searchable reads, the more it finds.", to: "/settings/integrations/new" },
};

export function useSteps() {
  const s = useOnboarding();
  const agent = useAgentPrompt();
  const done = new Set<Step>(s.done);
  if (agent.data?.reason === "connected") done.add("agent");
  return { done, dismissed: s.dismissed, count: STEPS.filter((x) => done.has(x)).length };
}

export function GettingStarted({ onTry }: { onTry: (q: string) => void }) {
  const { done, dismissed, count } = useSteps();
  if (dismissed || count === STEPS.length) return null;
  const next = STEPS.find((x) => !done.has(x));
  return (
    <section aria-label="Getting started" data-testid="getting-started" className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3">
      <div className="flex items-center gap-2">
        <p className="text-13 font-semibold">Getting started</p>
        <span className="tnum text-11 text-muted-foreground">{count} of {STEPS.length}</span>
        <span className="h-1 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden><span className="block h-full bg-accent" style={{ width: `${(count / STEPS.length) * 100}%` }} /></span>
        <button type="button" aria-label="Hide getting started" onClick={dismissOnboarding} className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-card-hover hover:text-foreground"><X className="size-3.5" /></button>
      </div>
      <ul className="flex flex-col">
        {STEPS.map((x) => {
          const t = TEXT[x];
          const ok = done.has(x);
          const inner = (
            <>
              <span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border", ok ? "border-transparent bg-accent text-accent-foreground" : "border-border-strong")}>{ok && <Check className="size-3 stroke-[2.5]" />}</span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className={cn("text-13", ok ? "text-muted-foreground line-through decoration-muted-foreground/50" : "font-medium")}>{t.label}</span>
                {x === next && <span className="text-xs text-muted-foreground">{t.hint}</span>}
              </span>
            </>
          );
          const cls = "flex w-full items-start gap-2.5 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-card-hover";
          return (
            <li key={x} data-step={x} data-done={ok ? "1" : "0"}>
              {t.to ? <Link to={t.to} className={cls}>{inner}</Link>
                : t.q ? <button type="button" className={cls} onClick={() => onTry(t.q!)}>{inner}</button>
                : <div className={cls}>{inner}</div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** "Getting started 2 of 5" in the sidebar footer while the list is open. */
export function GettingStartedPill() {
  const { dismissed, count } = useSteps();
  if (dismissed || count === STEPS.length) return null;
  return (
    <NavLink to="/" data-testid="getting-started-pill" className="flex h-7 items-center gap-2 rounded-md px-2 text-11 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground">
      <span className="tnum">Getting started {count} of {STEPS.length}</span>
    </NavLink>
  );
}

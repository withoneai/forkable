// A-01: lead a new person to connect an AI app. One hook (useAgentPrompt in
// lib/queries) and this component in two sizes: a one-line link in the sidebar,
// and a card onboarding or Home can place. It hides itself once any app is
// connected, and says "one step left" while an app waits for its sign-in.
import { NavLink } from "react-router-dom";
import { Bot } from "lucide-react";
import { useAgentPrompt } from "@/lib/queries";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";

export function ConnectAgentPrompt({ variant = "card", className }: { variant?: "card" | "sidebar"; className?: string }) {
  const q = useAgentPrompt();
  const p = q.data;
  if (!p?.show || !p.text) return null;
  const label = p.reason === "one_step_left" ? "Finish connecting your AI app" : "Use Searchable in your AI app";
  if (variant === "sidebar") {
    return (
      <NavLink to="/settings/agents" data-testid="agent-prompt-sidebar" title={p.text}
        className={cn("flex h-7 items-center gap-2 rounded-md px-2 text-11 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground", className)}>
        <Bot className="size-3.5 shrink-0" />
        <span className="truncate">{label}</span>
      </NavLink>
    );
  }
  return (
    <div className={cn("flex items-center gap-3 rounded-lg border border-border bg-card p-3", className)} data-testid="agent-prompt-card">
      <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-faint [&>svg]:size-4 [&>svg]:stroke-[1.75]"><Bot /></span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-13 font-semibold">{label}</p>
        <p className="text-xs text-muted-foreground">{p.text}</p>
      </div>
      <NavLink to="/settings/agents"><Button size="sm" variant="primary">{p.reason === "one_step_left" ? "Finish" : "Connect"}</Button></NavLink>
    </div>
  );
}

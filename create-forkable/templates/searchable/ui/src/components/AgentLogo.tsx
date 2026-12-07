// The real mark of each AI app Searchable names: Claude, Claude Code, Codex and Cursor.
// Claude's and Codex's marks carry their own colour and read on both themes; Cursor's is
// one colour, so it is drawn here and takes the text colour around it.
import claude from "@/assets/logos/claude.svg";
import claudeCode from "@/assets/logos/claude-code.svg";
import codex from "@/assets/logos/codex.svg";
import { cn } from "@/lib/utils";

export type AgentLogoId = "claude" | "claude-desktop" | "claude-code" | "codex" | "cursor";

const SRC: Partial<Record<AgentLogoId, string>> = { claude, "claude-desktop": claude, "claude-code": claudeCode, codex };

export function AgentLogo({ id, className }: { id: AgentLogoId; className?: string }) {
  if (id === "cursor") {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden className={cn("size-4 shrink-0", className)}>
        <path d="M11.503.131 1.891 5.678a.84.84 0 0 0-.42.726v11.188c0 .3.162.575.42.724l9.609 5.55a1 1 0 0 0 .998 0l9.61-5.55a.84.84 0 0 0 .42-.724V6.404a.84.84 0 0 0-.42-.726L12.497.131a1.01 1.01 0 0 0-.996 0M2.657 6.338h18.55c.263 0 .43.287.297.515L12.23 22.918c-.062.107-.229.064-.229-.06V12.335a.59.59 0 0 0-.295-.51l-9.11-5.257c-.109-.063-.064-.23.061-.23" />
      </svg>
    );
  }
  return <img src={SRC[id]} alt="" aria-hidden className={cn("size-4 shrink-0", className)} />;
}

/** The app that wrote an answer, from the stored model string ("claude-code:sonnet", "codex:gpt-..."); null for the sample's recorded answers. */
export function answerLogo(model: string): AgentLogoId | null {
  if (!model || model === "extractive" || model === "fixture") return null;
  const [engine, name = ""] = model.split(":");
  if (engine === "codex" || /^(gpt|o\d)/i.test(name)) return "codex";
  if (engine === "claude-code") return "claude-code";
  if (engine === "anthropic" || /claude/i.test(model)) return "claude";
  return null;
}

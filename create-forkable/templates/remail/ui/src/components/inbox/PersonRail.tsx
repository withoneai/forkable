import { Link } from "react-router-dom";
import { Check } from "lucide-react";
import type { ThreadResponse } from "@remail/core/api-types";
import { fmtDateTime, fmtListTime, TIER_LABEL } from "@/lib/utils";
import { Avatar } from "../ui/Avatar";
import { Badge } from "../ui/Badge";

export function PersonRail({ person, currentThreadId }: { person: ThreadResponse["person"]; currentThreadId: string }) {
  const status = { unknown: "First-time sender", let_in: "Known sender", screened_out: "Screened out" }[person.senderStatus];
  const rules = person.vip?.rules;
  const ruleLines = rules ? [
    rules.alwaysTop && "Always on top",
    rules.notify && "Notify",
    rules.neverDraft && "No drafts",
    rules.replyWithinHours ? `Reply within ${rules.replyWithinHours}h` : null,
    rules.followUpDays ? `Follow up after ${rules.followUpDays} days` : null,
  ].filter(Boolean) as string[] : [];
  const others = person.threadsWithThem.filter((t) => t.threadId !== currentThreadId);
  // With no tier, no rules and no other threads the rail would only repeat the name and address beside it.
  if (!person.vip && ruleLines.length === 0 && others.length === 0 && person.senderStatus !== "screened_out") return null;
  return (
    <aside className="flex w-60 shrink-0 flex-col overflow-y-auto border-l border-border bg-faint" aria-label="Person">
      {/* Same 44px and hairline as the reader's header, so the two line up. */}
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        <Avatar name={person.name} size="md" />
        <p className="min-w-0 truncate text-13 font-semibold" title={person.email}>{person.name}</p>
      </div>
      <div className="flex flex-col gap-5 p-4">
      {person.vip
        ? <div><Badge>VIP · {TIER_LABEL[person.vip.tier]}</Badge></div>
        : <p className={person.senderStatus === "screened_out" ? "text-xs text-destructive-text" : "text-xs text-muted-foreground"}>{status}</p>}
      {ruleLines.length > 0 && (
        <div>
          <p className="label-caps mb-1.5">Rules</p>
          <ul className="flex flex-col gap-1 text-xs">
            {ruleLines.map((l) => <li key={l} className="flex items-center gap-1.5"><Check className="size-3 text-muted-foreground" />{l}</li>)}
          </ul>
        </div>
      )}
      {others.length > 0 && (
        <div>
          <p className="label-caps mb-1.5">Other threads</p>
          <ul className="flex flex-col">
            {others.map((t) => (
              <li key={t.threadId}>
                <Link to={`/thread/${t.threadId}`} className="-mx-2 flex h-7 items-center gap-2 rounded-md px-2 text-xs transition-colors hover:bg-card-hover">
                  <span className="min-w-0 flex-1 truncate">{t.subject}</span>
                  <span className="tnum shrink-0 text-11 text-muted-foreground" title={fmtDateTime(t.lastMessageAt)}>{fmtListTime(t.lastMessageAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      </div>
    </aside>
  );
}

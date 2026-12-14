import { memo } from "react";
import { Paperclip, PenLine, Pin } from "lucide-react";
import type { InboxRow } from "@remail/core/api-types";
import type { Lane } from "@remail/core/types";
import { cn, fmtDateTime, fmtListTime, TIER_LABEL } from "@/lib/utils";
import { checkText, isSafetyCheck } from "@/lib/why";
import { Badge } from "../ui/Badge";
import { Tooltip } from "../ui/Tooltip";

export const rowDomId = (threadId: string) => `row-${threadId}`;

/**
 * A goal's title as a chip: the thing, not the verb. "Close the seed round" is
 * "Seed round", "Hire 2 senior engineers" is "Senior engineers". Sixteen
 * characters at most, cut at a word. The full title is the chip's tooltip.
 */
export function shortGoal(title: string): string {
  const words = title.trim().split(/\s+/);
  // Drop the leading verb, then articles and counts, as long as something is left to say.
  let rest = words.length > 2 ? words.slice(1) : words;
  while (rest.length > 1 && /^(the|a|an|our|my|your|\d+)$/i.test(rest[0]!)) rest = rest.slice(1);
  let t = rest.join(" ");
  t = t.charAt(0).toUpperCase() + t.slice(1);
  if (t.length <= 16) return t;
  const cut = t.slice(0, 16);
  const at = cut.lastIndexOf(" ");
  return `${(at > 6 ? cut.slice(0, at) : cut.slice(0, 15)).trimEnd()}…`;
}

/**
 * Why a row is here: one chip, the strongest reason first. Money or a
 * signature, then a follow-up that is due, then which goal, then VIP, new
 * sender, needs reply. A waiting draft is not a reason (the pen on the right
 * says that), and a chip never repeats the lane the list is already showing.
 */
/**
 * The guarded class: money, a signature or a legal deadline. The sorter sends
 * one flag for all three, so the chip says Sign only when the subject itself
 * asks for a signature, and Money otherwise.
 */
export function moneyLabel(row: Pick<InboxRow, "subject">): "Money" | "Sign" {
  return /\b(e-?sign\w*|sign(ature|atures|ed|ing)?|countersign\w*|docusign)\b/i.test(row.subject) ? "Sign" : "Money";
}
export const MONEY_TITLE = "Money, a signature or a legal deadline that is still open. Remail never files this.";

export function reasonFor(row: InboxRow, lane: Lane | undefined): { label: string; title: string; guarded?: boolean; handoff?: boolean } | null {
  // Back from a hand-off: Remail says why it handed the thread back, ahead of every other reason.
  if (row.handoff?.chip) return { label: row.handoff.chip, title: row.handoff.line, handoff: true };
  // Only while something is still owed, unsigned or waiting on a decision. A paid receipt carries no chip.
  if (row.moneyOpen) return { label: moneyLabel(row), title: MONEY_TITLE, guarded: true };
  if (row.followUpDue) return { label: "Follow up", title: "You wrote last and nobody answered. Time to nudge." };
  // The server sends the chip's words (the reader's own short title, else one it derived). `shortGoal` covers a row built by hand.
  if (row.goal) return { label: row.goal.shortTitle || shortGoal(row.goal.title), title: `Moves your goal: ${row.goal.title}` };
  if (row.vip && lane !== "vip") return { label: "VIP", title: `${row.vip.name} · ${TIER_LABEL[row.vip.tier]}` };
  if (row.lane === "screener" && lane !== "screener") return { label: "New sender", title: "First time this sender has written to you." };
  // Other holds what needs nothing, so a row there never says it needs a reply: Check says Remail was unsure.
  if (row.needsReply && lane !== "reply" && lane !== "other") return { label: "Needs reply", title: "Needs a reply from you." };
  return null;
}

/** Lays itself out from the list's own width (container query), not the screen's. */
export const Row = memo(function Row({ row, selected, open, onSelect, onOpen, onPin, account, lane, chipColumn = true }: {
  row: InboxRow; selected: boolean; open: boolean; onSelect: () => void; onOpen: () => void;
  /** Pins or unpins from the row. Without it the pin only shows, it does not act. */
  onPin?: () => void;
  /** All inboxes: which account the thread is in. */
  account?: string;
  /** The lane this list is showing, so the chip never repeats it. */
  lane?: Lane;
  /** False when no row in the list has a chip: the column folds away instead of leaving a hole. */
  chipColumn?: boolean;
}) {
  const unread = row.unread;
  const reason = reasonFor(row, lane);
  const chip = reason && (
    // On the open row the fill is the chip's own grey, so the chip steps up to the page colour to stay a chip.
    reason.guarded
      // Money or a signature: ink on an outline, no fill. It leads every other reason.
      ? <Badge data-reason data-money tone="outline" title={reason.title} className="min-w-0 max-w-full shrink border-border-strong text-foreground"><span className="truncate">{reason.label}</span></Badge>
      : reason.handoff
      // Back from Remail: the accent tone, the one chip in the app that is Remail's own voice.
      ? <Badge data-reason data-handoff title={reason.title} className="min-w-0 max-w-full shrink bg-accent/12 font-medium text-accent"><span className="truncate">{reason.label}</span></Badge>
      : <Badge data-reason title={reason.title} className={cn("min-w-0 max-w-full shrink", (open || selected) && "bg-background")}><span className="truncate">{reason.label}</span></Badge>
  );
  // At most one flag.
  const flag = row.screen === "quarantine" ? <Badge tone="destructive">Quarantined</Badge>
    : row.draftStale ? <Badge tone="warning" title="A newer message arrived after you edited your draft.">Newer message</Badge>
    // New senders is already where you decide, so "not sure enough to file" is not news there. A safety reason still shows.
    : row.check && (lane !== "screener" || isSafetyCheck(row.checkReason)) ? <Badge tone="warning" title={checkText(row.checkReason)}>Check</Badge>
    : row.replyLater ? <Badge tone="outline" title="You marked this to reply later.">Later</Badge>
    : null;
  const time = (
    <time dateTime={row.lastMessageAt} title={fmtDateTime(row.lastMessageAt)} className="tnum shrink-0 whitespace-nowrap text-right text-11 font-normal text-muted-foreground">
      {fmtListTime(row.lastMessageAt)}
    </time>
  );
  const clip = row.hasAttachments && (
    <span role="img" aria-label="Has an attachment" title="Has an attachment" className="flex shrink-0 items-center"><Paperclip className="size-3 text-muted-foreground" /></span>
  );
  // Pinned: a filled ink pin. Not pinned: nothing at rest, an outline on hover or selection that pins on click.
  const pin = (
    <span className="flex w-4 shrink-0 items-center justify-center">
      {row.pinned ? (
        <button type="button" data-pin="on" aria-label="Unpin" title="Pinned. Press P to unpin." tabIndex={-1} disabled={!onPin}
          onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onPin?.(); }}
          className="flex size-4 items-center justify-center rounded-sm text-foreground">
          <Pin className="size-3 fill-current" />
        </button>
      ) : onPin ? (
        <button type="button" data-pin="off" aria-label="Pin" title="Pin (P)" tabIndex={-1}
          onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onPin(); }}
          className={cn("size-4 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground", selected ? "hidden sm:flex" : "hidden sm:group-hover:flex")}>
          <Pin className="size-3" />
        </button>
      ) : null}
    </span>
  );
  const dot = <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", unread ? "bg-accent" : "bg-transparent")} />;
  // Whose move: a pen when a draft is waiting on you, nothing when the ball is yours to start.
  const owner = <span className="flex w-4 shrink-0 items-center justify-center">{row.hasDraft && <OwnerMark />}</span>;
  const sender = cn("truncate text-foreground", unread ? "font-semibold" : "font-normal");
  const subject = cn("text-foreground", unread ? "font-medium" : "font-normal");

  return (
    <div
      id={rowDomId(row.threadId)}
      role="option"
      aria-selected={selected}
      data-thread={row.threadId}
      data-pinned={row.pinned || undefined}
      onMouseDown={onSelect}
      onClick={onOpen}
      className={cn(
        "group relative mx-1.5 min-w-0 cursor-default select-none rounded-md text-13 outline-none transition-colors duration-75",
        // On a phone there is no keyboard cursor and no hover, so no row sits in a fill at rest.
        open ? "bg-muted" : selected ? "sm:bg-card-hover" : "sm:hover:bg-card-hover/60",
        // The keyboard's place in the list: a 2px accent bar, only while the list holds focus.
        selected && "before:absolute before:inset-y-2 before:left-0 before:hidden before:w-0.5 before:rounded-full before:bg-accent in-focus:before:block",
      )}
    >
      {unread && <span className="sr-only">Unread. </span>}

      {/* Narrow list: two lines, the subject gets the full width. */}
      <div className="flex flex-col gap-0.5 px-3 py-2.5 @min-[45rem]:hidden">
        <div className="flex min-w-0 items-center gap-2">
          {dot}
          <span className={cn("min-w-0 flex-1", sender)}>{row.from.name}</span>
          {flag}
          {clip}
          {pin}
          {account && <span className="max-w-30 shrink truncate text-11 text-muted-foreground" title={account}>{account}</span>}
          {time}
          {owner}
        </div>
        {/* The chip closes the line, so every subject starts under its sender. */}
        <div className="flex min-w-0 items-center gap-2 pl-3.5">
          <span className="min-w-0 flex-1 truncate">
            <span className={subject}>{row.subject}</span>
            {(row.handoff?.line || row.snippet) && <span data-row-line className="text-muted-foreground"> · {row.handoff?.line || row.snippet}</span>}
          </span>
          {chip && <span className="ml-auto flex max-w-28 shrink-0 items-center">{chip}</span>}
        </div>
      </div>

      {/* Wide list: one line in fixed columns, so every subject starts at the same x. */}
      <div className="hidden h-11 min-w-0 items-center gap-2 px-3 @min-[45rem]:flex">
        {dot}
        <span className={cn("w-40 shrink-0", sender)}>{row.from.name}</span>
        {chipColumn && <span className="flex w-28 shrink-0 items-center">{chip}</span>}
        {/* A long subject takes the line and the snippet gives way whole: with under 80px left it is not drawn at all, so no stray "· …" follows the subject. */}
        <span className="flex min-w-0 flex-1 items-baseline">
          <span className={cn("min-w-[4ch] shrink truncate", subject)}>{row.subject}</span>
          {(row.handoff?.line || row.snippet) && <span className="@container min-w-0 flex-1 basis-0"><span data-row-line className="hidden truncate whitespace-pre text-muted-foreground @[5rem]:block"> · {row.handoff?.line || row.snippet}</span></span>}
        </span>
        {flag}
        {clip}
        {pin}
        {account && <span className="w-36 shrink-0 truncate text-right text-11 text-muted-foreground" title={account}>{account}</span>}
        <span className="w-16 shrink-0 text-right">{time}</span>
        {owner}
      </div>
    </div>
  );
});

function OwnerMark() {
  return (
    <Tooltip label="Draft ready">
      <span aria-label="Draft ready" className="flex size-4 shrink-0 items-center justify-center">
        <PenLine className="size-3.5 stroke-[1.75] text-muted-foreground" />
      </span>
    </Tooltip>
  );
}

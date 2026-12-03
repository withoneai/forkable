import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { MoreHorizontal, Paperclip, RefreshCw, Send } from "lucide-react";
import { cn } from "@/lib/utils";
import { AttendeeInput, type Attendee } from "../calendar/AttendeeInput";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Menu, type MenuItem } from "../ui/Menu";

/**
 * The one writing box (docs/COMPOSER.md). The Reader's reply, the reply on a Next card and Compose are all this
 * box: one frame whose border is the only focus mark, recipients as chips, an optional subject, a body that grows
 * with the text up to a ceiling and then scrolls, and one quiet action row. What to do to the words sits on the
 * left (Rewrite, folded; Offer times), the save state and the one primary action on the right, with its key on
 * the button. The host owns what the buttons do: this draws the box and keeps Esc and focus in their place.
 */

export type SaveState = "idle" | "saving" | "saved" | "error";

export interface ComposerRecipients {
  to: Attendee[];
  cc: Attendee[];
  bcc: Attendee[];
  onChange: (next: { to: Attendee[]; cc: Attendee[]; bcc: Attendee[] }) => void;
  /** False: shown as plain names (a reply whose mailbox answers the thread's people as they are). */
  editable?: boolean;
  /** Why they cannot be changed, said where a person would look. */
  lockedNote?: string;
  autoFocus?: boolean;
}

export interface ComposerPrimary {
  label: string;
  onClick: () => void;
  /** The key, shown on the button ("⌘ ↵", "↵"). Hidden on a phone. */
  keyHint?: string;
  loading?: boolean;
  disabled?: boolean;
  title?: string;
  /** Armed: the button is asking ("Send to Riley?") and the frame says so. */
  armed?: boolean;
  /** Extra data attributes on the button, for the host's tests. */
  attrs?: Record<string, string>;
}

export function Composer({
  mailboxId, label, recipients, subject, body, onBodyChange, onBodyBlur, bodyRef, bodyLabel, placeholder, readOnly, onReadOnlyClick,
  autoFocusBody, above, below, rewrite, tools, status, menu, primary, secondary, footnote, attachNote, className, size = "reply",
  actionsTarget,
}: {
  mailboxId: string;
  /** The section's name for a screen reader ("Draft", "New message"). */
  label: string;
  recipients?: ComposerRecipients;
  subject?: { value: string; onChange: (v: string) => void; autoFocus?: boolean };
  body: string;
  onBodyChange?: (v: string) => void;
  onBodyBlur?: () => void;
  bodyRef?: RefObject<HTMLTextAreaElement | null>;
  bodyLabel: string;
  placeholder?: string;
  /** The body shows as text, not a field: an armed send shows exactly what goes. A click asks to edit. */
  readOnly?: boolean;
  onReadOnlyClick?: () => void;
  autoFocusBody?: boolean;
  /** Inside the frame, above the field: the two answers, "they wrote again", "rewritten". */
  above?: ReactNode;
  /** Inside the frame, under the field: the draft checks, a refusal. */
  below?: ReactNode;
  /** Rewrite with an instruction, folded into one control. The field opens in place of the tools. */
  rewrite?: { onSubmit: (instruction: string) => Promise<boolean>; pending?: boolean; disabled?: boolean };
  /** More controls on the left of the action row (Offer times). */
  tools?: ReactNode;
  status?: ReactNode;
  menu?: MenuItem[];
  primary?: ComposerPrimary;
  /** Beside the primary, after it: "Save draft", "Not yet". */
  secondary?: ReactNode;
  /** The one quiet line under the box. */
  footnote?: ReactNode;
  /** Attachments: what the mailbox allows, said plainly where a paperclip would be. */
  attachNote?: string;
  className?: string;
  /** "reply": grows from five lines. "sheet": Compose, a little taller at rest and fills a phone sheet. */
  size?: "reply" | "sheet";
  /**
   * Draw the action row into this element instead of under the body: on a phone the host docks it to the bottom of
   * the screen so send stays in reach under a long draft. The row is the same row; only where it sits changes.
   */
  actionsTarget?: HTMLElement | null;
}) {
  const docked = !!actionsTarget;
  const [rewriting, setRewriting] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [ccShown, setCcShown] = useState(false);
  const [bccShown, setBccShown] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const field = bodyRef ?? ownRef;
  useEffect(() => { if (!attachOpen) return; const t = setTimeout(() => setAttachOpen(false), 6000); return () => clearTimeout(t); }, [attachOpen]);

  const r = recipients;
  const dock = (row: ReactNode) => (actionsTarget ? createPortal(row, actionsTarget) : row);
  // Each of Cc and Bcc shows only when it holds someone or was asked for.
  const showCc = !!r && (ccShown || r.cc.length > 0);
  const showBcc = !!r && (bccShown || r.bcc.length > 0);
  const editable = r?.editable !== false;
  const closeRewrite = () => { setRewriting(false); setInstruction(""); };
  // A rewrite that came back folds the field away; one that failed keeps the instruction for another try.
  const submitRewrite = async () => {
    if (!rewrite || rewrite.pending) return;
    if (await rewrite.onSubmit(instruction.trim())) closeRewrite();
  };

  const row = (name: string, list: Attendee[], key: "to" | "cc" | "bcc", focus?: boolean) => (
    <div className="flex min-h-9 items-start gap-2 border-b border-border px-3 py-1.5" data-recipients={key}>
      <span className="w-12 shrink-0 text-13 leading-6 text-muted-foreground">{name}</span>
      {editable ? (
        <span className="min-w-0 flex-1">
          <AttendeeInput mailboxId={mailboxId} value={list} onChange={(next) => r!.onChange({ to: r!.to, cc: r!.cc, bcc: r!.bcc, [key]: next })} autoFocus={focus} bare label={name} placeholder={key === "to" ? "Name or email" : ""} />
        </span>
      ) : (
        <span className="min-w-0 flex-1 truncate text-13 leading-6" title={r?.lockedNote}>{list.map((a) => a.name || a.email).join(", ")}</span>
      )}
      {key === "to" && editable && (!showCc || !showBcc) && (
        <span className="flex shrink-0 items-center gap-1 leading-6">
          {!showCc && <button type="button" data-show-cc onClick={() => setCcShown(true)} className="rounded-sm px-1 text-11 text-muted-foreground hover:text-foreground">Cc</button>}
          {!showBcc && <button type="button" data-show-bcc onClick={() => setBccShown(true)} className="rounded-sm px-1 text-11 text-muted-foreground hover:text-foreground">Bcc</button>}
        </span>
      )}
    </div>
  );

  return (
    <section
      aria-label={label}
      data-composer={size}
      data-armed={primary?.armed || undefined}
      className={cn("flex min-w-0 flex-col", size === "sheet" && "min-h-0 flex-1", className)}
    >
      <div
        className={cn(
          "flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card shadow-xs transition-colors duration-150",
          // Armed: the frame takes the Send button's own colour, so the state is plain without reading a label.
          primary?.armed ? "border-accent" : "border-border focus-within:border-foreground/30",
          // In Compose the dialog is the frame: the box gives up its own border so there is one edge, not two.
          size === "sheet" && "flex-1 rounded-none border-0 bg-transparent shadow-none",
        )}
        // Clicking the padding under the last line puts the caret in the text.
        onMouseDown={(e) => { if (e.target === e.currentTarget && !readOnly) { e.preventDefault(); field.current?.focus(); } }}
      >
        {r && (
          <>
            {row("To", r.to, "to", r.autoFocus)}
            {showCc && row("Cc", r.cc, "cc")}
            {showBcc && row("Bcc", r.bcc, "bcc")}
            {!editable && r.lockedNote && <p className="border-b border-border px-3 py-1.5 text-11 text-muted-foreground">{r.lockedNote}</p>}
          </>
        )}
        {subject && (
          <label className="flex h-9 items-center gap-2 border-b border-border px-3">
            <span className="w-12 shrink-0 text-13 text-muted-foreground">Subject</span>
            <input value={subject.value} onChange={(e) => subject.onChange(e.target.value)} aria-label="Subject" data-autofocus={subject.autoFocus ? "" : undefined} className="h-full min-w-0 flex-1 bg-transparent text-13 text-foreground outline-none" />
          </label>
        )}
        {above}
        {readOnly ? (
          <button type="button" onClick={onReadOnlyClick} data-composer-text className="block max-h-[45vh] w-full overflow-y-auto whitespace-pre-wrap px-3 py-3 text-left text-sm leading-relaxed text-foreground">
            {body}
          </button>
        ) : (
          <textarea
            ref={field}
            value={body}
            onChange={(e) => onBodyChange?.(e.target.value)}
            onBlur={onBodyBlur}
            placeholder={placeholder}
            aria-label={bodyLabel}
            data-autofocus={autoFocusBody ? "" : undefined}
            className={cn(
              // Grows with the text from about five lines, stops at the ceiling, then scrolls inside.
              "block w-full resize-none bg-transparent px-3 py-3 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground [field-sizing:content]",
              size === "sheet" ? "min-h-48 max-h-[45vh] max-sm:max-h-none max-sm:min-h-0 max-sm:flex-1" : "min-h-36 max-h-[45vh]",
            )}
          />
        )}
        {below}
        {(primary || rewrite || tools || status || menu || secondary) && dock(
          <div data-composer-actions={docked ? "docked" : "inline"} className={cn("flex shrink-0 items-center gap-1.5", docked ? "min-w-0" : "border-t border-border px-2 py-1.5", size === "sheet" && !docked && "max-sm:order-first max-sm:border-b max-sm:border-t-0")}>
            {rewriting && rewrite ? (
              <form
                data-rewrite
                className="fade-in flex min-w-0 flex-1 items-center gap-1.5"
                onSubmit={(e) => { e.preventDefault(); void submitRewrite(); }}
                onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeRewrite(); field.current?.focus(); } }}
              >
                <Input autoFocus value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="Shorter. Warmer. Say no, kindly." aria-label="Rewrite instruction" className="h-8 min-w-0 flex-1 border-0 bg-transparent px-1 shadow-none hover:border-0 focus:border-0 focus:shadow-none" />
                <Button size="sm" type="submit" loading={rewrite.pending}>Rewrite</Button>
                <Button size="sm" variant="ghost" onClick={closeRewrite}>Cancel</Button>
              </form>
            ) : (
              <>
                <div className={cn("flex min-w-0 items-center gap-0.5 overflow-hidden", !docked && "flex-1")}>
                  {rewrite && (
                    <Button size="sm" variant="ghost" icon={<RefreshCw />} disabled={rewrite.disabled} onClick={() => setRewriting(true)} aria-expanded={false} aria-label="Rewrite with an instruction" title="Rewrite with an instruction" data-rewrite-open>
                      <span className="max-sm:hidden">Rewrite</span>
                    </Button>
                  )}
                  {tools}
                  {attachNote && (
                    <span className="relative">
                      <IconButton label="Attach a file" size="sm" tooltip={!attachOpen} onClick={() => setAttachOpen((v) => !v)} aria-expanded={attachOpen} data-attach><Paperclip /></IconButton>
                      {attachOpen && <span role="note" data-attach-note className="fade-in absolute bottom-full left-0 z-20 mb-1.5 w-64 rounded-md border border-border bg-card px-2.5 py-2 text-xs leading-snug text-muted-foreground shadow-float">{attachNote}</span>}
                    </span>
                  )}
                </div>
                <div className={cn("flex items-center gap-1.5", docked ? "min-w-0 flex-1 justify-end" : "shrink-0")}>
                  {status}
                  {menu && menu.length > 0 && (
                    <Menu
                      open={moreOpen}
                      onClose={() => setMoreOpen(false)}
                      align="end"
                      className="bottom-full top-auto mb-1 mt-0 w-52"
                      items={menu.map((m) => ({ ...m, onSelect: () => { setMoreOpen(false); m.onSelect(); } }))}
                      anchor={<IconButton label="More" size="sm" tooltip={!moreOpen} active={moreOpen} onClick={() => setMoreOpen((v) => !v)} aria-haspopup="menu" aria-expanded={moreOpen}><MoreHorizontal /></IconButton>}
                    />
                  )}
                  {secondary}
                  {primary && (
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<Send />}
                      loading={primary.loading}
                      disabled={primary.disabled}
                      onClick={primary.onClick}
                      title={primary.title}
                      data-composer-primary
                      className={docked ? "min-w-0 flex-1" : undefined}
                      {...primary.attrs}
                      trailing={primary.keyHint ? <span className="font-normal opacity-80 max-sm:hidden">{primary.keyHint}</span> : undefined}
                    >
                      {primary.label}
                    </Button>
                  )}
                </div>
              </>
            )}
          </div>,
        )}
      </div>
      {footnote && <p data-composer-footnote className="mt-1.5 px-1 text-11 text-muted-foreground">{footnote}</p>}
    </section>
  );
}

/** Saving, Saved, Could not save (with Retry). Nothing while idle. */
export function SaveStatus({ state, onRetry }: { state: SaveState; onRetry: () => void }) {
  if (state === "idle") return null;
  if (state === "error") {
    return (
      <span role="alert" data-save-state="error" className="flex items-center gap-1.5 text-11 text-destructive-text">
        Could not save
        <button type="button" onClick={onRetry} className="font-medium underline underline-offset-2">Retry</button>
      </span>
    );
  }
  return <span aria-live="polite" data-save-state={state} className="text-11 text-muted-foreground max-sm:hidden">{state === "saving" ? "Saving…" : "Saved"}</span>;
}

/** What the mailbox can attach today: nothing. Said plainly, once, where a paperclip would be. */
export const ATTACH_NOTE = "Remail cannot attach files yet. Attach the file in your mail app, or send a link.";

/** Addresses as chips: a bare address list to the composer's chip shape and back. */
export const toAttendees = (list: string[] | undefined): Attendee[] => (list ?? []).map((email) => ({ email, name: null }));
export const toEmails = (list: Attendee[]): string[] => list.map((a) => a.email);

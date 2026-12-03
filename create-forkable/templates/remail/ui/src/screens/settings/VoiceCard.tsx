import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { useVoice, useVoiceMutations } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { offerUndo } from "@/lib/undo";
import { Badge } from "@/components/ui/Badge";
import { Button, Spinner } from "@/components/ui/Button";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { LoadError } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { Textarea } from "@/components/ui/Input";
import { ListSkeleton } from "@/components/ui/Skeleton";
import { SectionTitle } from "./SettingsLayout";

/**
 * The server keeps at most six lines of 140 characters (VOICE_MAX_LINES, VOICE_LINE_MAX), and the editor holds
 * the same line: a seventh would be dropped without a word. The learner also writes six, so the card opens at
 * the cap. It says so only when you ask for one more.
 */
const MAX_LINES = 6;
const MAX_CHARS = 140;
const later = (fn: () => void) => setTimeout(fn, 0);

/**
 * How drafts read: a few plain lines Remail learned from mail you sent. Each
 * line is yours to change. Relearn reads your sent mail again and replaces
 * them, your edits included.
 */
export function VoiceCard({ mailboxId }: { mailboxId: string }) {
  const q = useVoice(mailboxId);
  const { save, relearn } = useVoiceMutations(mailboxId);
  const v = q.data;
  const [lines, setLines] = useState<string[]>([]);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [editing, setEditing] = useState<number | null>(null);
  const [full, setFull] = useState(false);
  useEffect(() => { if (v) setLines(v.voice.lines); }, [v]);
  useEffect(() => { if (lines.length < MAX_LINES) setFull(false); }, [lines.length]);

  const commit = (next: string[]) => {
    const clean = next.map((l) => l.trim().slice(0, MAX_CHARS)).filter(Boolean).slice(0, MAX_LINES);
    if (!v || JSON.stringify(clean) === JSON.stringify(v.voice.lines)) { setLines(clean); return; }
    setState("saving");
    save.mutate(clean, { onSuccess: () => setState("saved"), onError: () => setState("error") });
  };
  const learn = () => {
    const before = v?.voice.lines ?? [];
    relearn.mutate(undefined, {
      onSuccess: (r) => {
        setState("idle");
        if (r.inUse === "neutral") { toast({ title: "Not enough sent mail yet", detail: `Remail needs ${r.minSamples} of your emails to learn from.` }); return; }
        const undo = before.length > 0 ? offerUndo(() => { save.mutate(before); later(() => toast({ title: "Your earlier lines are back" })); }) : null;
        toast({ title: "Voice updated", detail: `learned from ${r.voice.sampleSize} sent emails`, actions: undo ? [{ label: "Undo", onClick: undo }] : undefined });
      },
    });
  };

  if (q.isPending) return <div className="flex flex-col gap-2"><SectionTitle title="Your voice" /><ListSkeleton rows={3} /></div>;
  if (q.isError || !v) return <div className="flex flex-col gap-2"><SectionTitle title="Your voice" /><LoadError what="your voice" error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} className="rounded-lg border border-border bg-card py-10" /></div>;

  const neutral = v.inUse === "neutral";
  const never = v.voice.learnedAt === null;
  const busy = relearn.isPending;
  const learned = v.voice.learnedAt ? new Date(v.voice.learnedAt).toLocaleDateString(undefined, { month: "long", day: "numeric" }) : null;
  const n = v.voice.sampleSize;
  const hint = neutral
    ? never
      ? "Remail has not read your sent mail yet. Until it does, drafts are short and plain."
      : n < v.minSamples
        ? `Not enough sent mail yet. Remail writes short and plain until it has read ${v.minSamples} of your emails.`
        : "No lines yet. Remail writes short and plain until you add one."
    : `Learned from ${n} ${n === 1 ? "email" : "emails"} you sent. Remail writes drafts this way.`;
  const shown = neutral && lines.length === 0 ? v.neutralLines : lines;
  const readOnly = neutral && lines.length === 0;

  return (
    <section className="flex flex-col gap-2" aria-label="Your voice" data-voice={v.inUse}>
      <SectionTitle title="Your voice" hint={hint}>
        <span className="flex items-center gap-2">
          {state !== "idle" && !busy && (
            state === "error"
              ? <span role="alert" className="text-11 text-destructive-text">Could not save</span>
              : <span aria-live="polite" className="text-11 text-muted-foreground">{state === "saving" ? "Saving…" : "Saved"}</span>
          )}
          {v.inUse === "edited" && <Badge tone="outline">Edited</Badge>}
        </span>
      </SectionTitle>
      <div className="divide-y divide-border rounded-lg border border-border bg-card" aria-busy={busy}>
        {shown.map((line, i) => (
          <div key={`${i}-${readOnly ? "n" : "l"}`} data-voice-line className="flex min-h-9 items-center gap-2 px-3 py-1">
            {readOnly ? (
              <p className="flex-1 px-1 text-13 text-muted-foreground">{line}</p>
            ) : (
              <>
                <Textarea
                  rows={1}
                  value={line}
                  disabled={busy}
                  maxLength={MAX_CHARS}
                  aria-label={`Voice line ${i + 1}`}
                  onChange={(e) => setLines((ls) => ls.map((l, j) => (j === i ? e.target.value.replace(/\n/g, " ").slice(0, MAX_CHARS) : l)))}
                  onFocus={() => setEditing(i)}
                  onBlur={() => { setEditing(null); commit(lines); }}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); } if (e.key === "Escape") setLines(v.voice.lines); }}
                  className="min-h-7 flex-1 resize-none border-transparent bg-transparent px-1 py-1 text-13 leading-snug shadow-none [field-sizing:content] hover:border-border"
                />
                {/* The count shows on the line being edited, and turns amber for the last twenty characters. */}
                {editing === i && (
                  <span data-voice-count aria-live="polite" className={`tnum shrink-0 text-11 ${line.length >= MAX_CHARS - 20 ? "text-warning-text" : "text-muted-foreground"}`}>{line.length} of {MAX_CHARS}</span>
                )}
                <IconButton size="sm" label="Remove this line" disabled={busy} onClick={() => commit(lines.filter((_, j) => j !== i))}><X /></IconButton>
              </>
            )}
          </div>
        ))}
        {(
          <div className="flex items-center gap-2 px-2 py-1.5">
            <Button size="sm" variant="ghost" icon={<Plus />} disabled={busy} onClick={() => (lines.length >= MAX_LINES ? setFull(true) : setLines((ls) => [...ls, ""]))}>Add a line</Button>
            {/* The count is news only near the cap, and never under the plain defaults, which are not lines of yours. */}
            {!readOnly && (full || lines.length === MAX_LINES - 1) && (
              <span data-voice-limit role={full ? "status" : undefined} className="tnum ml-auto pr-1 text-11 text-muted-foreground">
                {full ? `Remail keeps ${MAX_LINES} lines. Remove one to add another.` : `${lines.length} of ${MAX_LINES} lines`}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground" data-voice-status>
          {busy ? <><Spinner /> Reading your sent mail</>
            : relearn.isError ? <span role="alert">Remail could not read your sent mail.</span>
            : readOnly ? "These are Remail's plain defaults. Add a line to make them yours."
            : learned ? `Learned ${learned} from your last ${n} sent ${n === 1 ? "email" : "emails"}. One voice for everyone you write to.`
            : "One voice for everyone you write to."}
        </p>
        {relearn.isError ? <Button size="sm" onClick={learn}>Retry</Button>
          : never ? <Button size="sm" loading={busy} onClick={learn}>Learn from sent mail</Button>
          : v.inUse === "edited"
            ? <ConfirmButton size="sm" loading={busy} confirmLabel="Relearn? Your edits are replaced." onConfirm={learn}>Relearn</ConfirmButton>
            : <Button size="sm" loading={busy} disabled={neutral && n < v.minSamples} title={neutral && n < v.minSamples ? `Remail needs ${v.minSamples} of your sent emails to learn from` : undefined} onClick={learn}>Relearn</Button>}
      </div>
    </section>
  );
}

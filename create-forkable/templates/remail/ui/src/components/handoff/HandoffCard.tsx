import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ApiHandoff } from "@remail/core/api-types";
import { fmtNextCheck, useHandoffMutations } from "@/lib/handoff";
import { toast } from "@/lib/toast";
import { offerUndo } from "@/lib/undo";
import { cn, fmtRelative, MOD } from "@/lib/utils";
import { Logo } from "../Logo";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Kbd } from "../ui/Kbd";

/** What Remail did on this hand-off, oldest first. Folded by default; the line above says where it stands. */
export function HandoffLog({ log, open, onToggle }: { log: ApiHandoff["log"]; open: boolean; onToggle: () => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-fit items-center gap-1 text-11 font-medium text-muted-foreground hover:text-foreground">
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        What Remail did
      </button>
      {open && (
        <ol data-handoff-log className="flex flex-col gap-1 border-l border-border pl-3">
          {log.map((e, i) => (
            <li key={i} className="flex min-w-0 items-baseline gap-2 text-xs">
              <time className="tnum w-12 shrink-0 text-11 text-muted-foreground" dateTime={e.at}>{fmtRelative(e.at)}</time>
              <span className={cn("min-w-0", e.who === "remail" ? "text-foreground" : "text-muted-foreground")}>{e.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * The hand-off on an open thread, in Remail's own voice. Working: what it waits for and when it looks again.
 * Ready: the draft below is Remail's, sent with the normal send key. Stuck: its one question, answered here.
 * Done: what it did. Take it back is always one click.
 */
export function HandoffCard({ mailboxId, handoff, onDone }: { mailboxId: string; handoff: ApiHandoff; onDone: () => void }) {
  const mut = useHandoffMutations(mailboxId);
  const [logOpen, setLogOpen] = useState(false);
  const [answer, setAnswer] = useState("");
  const h = handoff;

  const takeBack = () => mut.cancel.mutate(h, {
    onSuccess: () => {
      const undo = offerUndo(() => mut.resume.mutate(h));
      toast({ title: "Taken back", detail: "The thread is yours again", actions: [{ label: "Undo", onClick: undo }] });
    },
    onError: (e) => toast({ title: "Could not take it back", detail: e.message, tone: "destructive" }),
  });
  const send = () => {
    const text = answer.trim();
    if (!text) return;
    mut.answer.mutate({ handoff: h, text }, {
      onSuccess: () => { setAnswer(""); toast({ title: "Remail has your answer", detail: "It is working on it again" }); },
      onError: (e) => toast({ title: "Answer not sent", detail: e.message, tone: "destructive" }),
    });
  };

  const head = h.state === "working" ? "Remail is on this"
    : h.state === "ready" ? "Ready to send"
    : h.state === "stuck" ? "Remail needs you"
    : "Remail handed this back";

  return (
    <section data-handoff-card data-state={h.state} aria-label="Hand-off" className="flex flex-col gap-3 rounded-lg border border-border bg-card px-4 py-3.5">
      <div className="flex items-start gap-2.5">
        <Logo size={16} className="mt-0.5 shrink-0 text-foreground" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="flex flex-wrap items-baseline gap-x-2 text-13">
            <span className="font-medium">{head}</span>
            <span className="min-w-0 truncate text-xs text-muted-foreground" title={h.goal}>{h.goal}</span>
          </p>
          <p data-handoff-line className="text-sm leading-[1.55]">
            {h.line}
            {h.state === "working" && h.nextCheckAt && <span className="text-muted-foreground"> · checks again {fmtNextCheck(h.nextCheckAt)}</span>}
          </p>
          {h.state === "ready" && (
            <p className="text-xs text-muted-foreground">
              The draft is below. Read it, change what you like, and send it with <Kbd className="mx-0.5 inline-flex align-baseline">{MOD}</Kbd><Kbd className="inline-flex align-baseline">Enter</Kbd> from the reply box. Remail keeps going after you send.
            </p>
          )}
        </div>
      </div>

      {h.state === "stuck" && (
        <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <Input data-handoff-answer value={answer} maxLength={300} onChange={(e) => setAnswer(e.target.value)} placeholder="Your answer" aria-label="Your answer" className="h-8 min-w-0 flex-1" />
          <Button size="sm" variant="primary" type="submit" disabled={!answer.trim()} loading={mut.answer.isPending}>Answer</Button>
        </form>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <HandoffLog log={h.log} open={logOpen} onToggle={() => setLogOpen((v) => !v)} />
        <div className="flex items-center gap-1">
          {h.state === "done" && <Button size="sm" onClick={onDone} trailing={<Kbd>E</Kbd>}>Done</Button>}
          <Button size="sm" variant="ghost" data-take-back loading={mut.cancel.isPending} onClick={takeBack}>Take it back</Button>
        </div>
      </div>
    </section>
  );
}

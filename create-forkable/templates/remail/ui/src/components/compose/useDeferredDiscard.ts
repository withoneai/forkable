import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/lib/toast";
import { offerUndo } from "@/lib/undo";

/** How long a discarded draft can come back before it is discarded for real. */
export const DISCARD_UNDO_MS = 8000;

/**
 * Discard with Undo for a saved reply. The draft leaves the screen at once; the discard itself waits a few seconds
 * so Undo (the toast's button, or Z) can bring it back untouched. Leaving the thread, or the time running out,
 * commits it. Nothing on the server changes until then.
 */
export function useDeferredDiscard(commit: (draftId: string) => void) {
  const [hidden, setHidden] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  const flush = useCallback(() => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const id = pending.current;
    pending.current = null;
    if (id) commitRef.current(id);
  }, []);
  // Leaving the screen or the thread commits what was waiting.
  useEffect(() => () => flush(), [flush]);

  const discard = useCallback((draftId: string, what?: string) => {
    flush();
    pending.current = draftId;
    setHidden(draftId);
    timer.current = setTimeout(() => { flush(); }, DISCARD_UNDO_MS);
    const undo = offerUndo(() => {
      if (pending.current !== draftId) return;
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      pending.current = null;
      setHidden(null);
      setTimeout(() => toast({ title: "Draft back" }), 0);
    });
    toast({ title: "Draft discarded", detail: what, ttl: DISCARD_UNDO_MS, actions: [{ label: "Undo", onClick: undo }] });
  }, [flush]);

  return { hidden, discard, flush };
}

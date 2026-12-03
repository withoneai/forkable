// One undo for the whole app: the last thing that can be taken back. A toast's
// Undo button and the Z key run the same function, once. A new action replaces
// the old one, the way a new toast replaces the old toast.
let last: (() => void) | null = null;

/** Remember how to take the last action back. Returns the handler for the toast's Undo button. */
export function offerUndo(fn: () => void): () => void {
  const run = () => { if (last !== run) return; last = null; fn(); };
  last = run;
  return run;
}

/** Z. True when there was something to undo. */
export function runUndo(): boolean {
  if (!last) return false;
  last();
  return true;
}

/** Once per browser: true the first time a hint is asked for, false ever after. */
export function firstTime(key: string): boolean {
  try {
    const k = `remail.seen.${key}`;
    if (localStorage.getItem(k)) return false;
    localStorage.setItem(k, "1");
    return true;
  } catch { return false; }
}

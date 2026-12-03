import { useSyncExternalStore } from "react";

export interface ToastAction { label: string; onClick: () => void }

export interface Toast {
  id: number;
  title: string;
  detail?: string;
  /** One action. Kept for the many callers that have just one; `actions` takes two. */
  action?: ToastAction;
  /** At most two. Undo is always the last one and always shows Z. */
  actions?: ToastAction[];
  tone?: "neutral" | "destructive";
  ttl: number;
  /** When it appeared. Its buttons ignore a click in the first 350ms: the tail of a double click meant for what was there before. */
  at: number;
}

let toasts: Toast[] = [];
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** One toast at a time: a new one replaces the old. Six seconds; pass `ttl: 10_000` when it asks a question. */
export function toast(input: Omit<Toast, "id" | "ttl" | "at"> & { ttl?: number }): number {
  const id = ++seq;
  const t: Toast = { ttl: 6000, ...input, id, at: Date.now() };
  toasts = [t];
  emit();
  if (t.ttl > 0) setTimeout(() => dismissToast(id), t.ttl);
  return id;
}

export function dismissToast(id: number) {
  if (!toasts.some((t) => t.id === id)) return;
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function useToasts(): Toast[] {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => toasts,
    () => toasts,
  );
}

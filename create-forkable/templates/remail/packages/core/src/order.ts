import type { Lane } from "./types.js";

// Your order: how rows in a list sort. Pins first, since a pin is yours. In
// the Goals lane your goal order comes next, above any per-thread score, so
// every thread for your first goal sits above every thread for your second.
// Then priority, then your goal order again as the tie-break anywhere else,
// then the newest message. See docs/ORDER.md.

export interface Rankable {
  pinned: boolean;
  lane: Lane;
  priority: number;
  lastMessageAt: string;
  /** The position of the thread's goal in your list (0 is first), or null when it moves no goal. */
  goalPosition: number | null;
}

const pos = (p: number | null) => (p === null || p === undefined ? Number.POSITIVE_INFINITY : p);

/** Sorts two rows the way every list does. Negative puts `a` first. */
export function compareRank(a: Rankable, b: Rankable): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  const ga = pos(a.goalPosition);
  const gb = pos(b.goalPosition);
  if (a.lane === "goals" && b.lane === "goals" && ga !== gb) return ga < gb ? -1 : 1;
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (ga !== gb) return ga < gb ? -1 : 1;
  return b.lastMessageAt.localeCompare(a.lastMessageAt);
}

/** Rows sorted by `compareRank`, the input left as it was. */
export function rankRows<T extends Rankable>(rows: T[]): T[] {
  return [...rows].sort(compareRank);
}

/**
 * A new order for a list of ids: `ids` must name every current id once. Returns
 * the positions to store (id to 0, 1, 2 ...), or a reason in words when the
 * list does not match.
 */
export function reorder(current: string[], ids: unknown): { ok: true; positions: Map<string, number> } | { ok: false; reason: string } {
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) return { ok: false, reason: "ids must be a list of goal ids" };
  const list = ids as string[];
  if (new Set(list).size !== list.length) return { ok: false, reason: "A goal is listed twice" };
  const have = new Set(current);
  if (list.length !== current.length || !list.every((id) => have.has(id))) return { ok: false, reason: "The order must name every goal once" };
  return { ok: true, positions: new Map(list.map((id, i) => [id, i])) };
}

/** The part of an inbox row the order reads. */
export function rankOf(row: { pinned: boolean; lane: Lane; priority: number; lastMessageAt: string; goal: { position?: number } | null }): Rankable {
  return { pinned: row.pinned, lane: row.lane, priority: row.priority, lastMessageAt: row.lastMessageAt, goalPosition: typeof row.goal?.position === "number" ? row.goal.position : null };
}

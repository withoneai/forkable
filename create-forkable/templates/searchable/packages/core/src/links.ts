// E-57: a link Searchable shows or hands an agent opens a web page or writes an email, nothing
// else. An item's url and a meeting's joinUrl come from provider data (an organiser sets a
// conference link), so a javascript:, data: or custom app scheme is dropped, not shown.

const SAFE = new Set(["https:", "http:", "mailto:"]);

/** The link when its scheme is https, http or mailto; otherwise null. */
export function safeLink(u: unknown): string | null {
  if (typeof u !== "string" || !u.trim()) return null;
  try {
    const p = new URL(u.trim());
    return SAFE.has(p.protocol) ? u.trim() : null;
  } catch {
    return null;
  }
}

/** Facets with an unsafe joinUrl taken out. */
export function safeFacets<T extends Record<string, unknown> | null | undefined>(f: T): T {
  if (!f || typeof f !== "object" || !("joinUrl" in f)) return f;
  const j = safeLink((f as Record<string, unknown>).joinUrl);
  if (j === (f as Record<string, unknown>).joinUrl) return f;
  const { joinUrl: _drop, ...rest } = f as Record<string, unknown>;
  return (j ? { ...rest, joinUrl: j } : rest) as T;
}

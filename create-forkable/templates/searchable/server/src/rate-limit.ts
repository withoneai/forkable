// Calls a minute per signed-in app (audit A, robustness): one runaway agent loop must not
// starve the person's own app or another agent. A token bucket per OAuth client, in memory
// (one Searchable per computer). The browser session is never limited here.

export interface Limit { perMinute: number; burst: number }

/** MCP tool calls and REST calls with a bearer, per OAuth client. */
export const MCP_LIMIT: Limit = { perMinute: Number(process.env.SEARCHABLE_MCP_PER_MINUTE ?? 600), burst: 200 };
export const API_LIMIT: Limit = { perMinute: Number(process.env.SEARCHABLE_API_PER_MINUTE ?? 600), burst: 200 };

const buckets = new Map<string, { tokens: number; at: number }>();

/** Takes one call from the client's bucket. Returns the seconds to wait when it is empty, else 0. */
export function takeCall(key: string, limit: Limit, now = Date.now()): number {
  const rate = limit.perMinute / 60_000;
  const b = buckets.get(key) ?? { tokens: limit.burst, at: now };
  b.tokens = Math.min(limit.burst, b.tokens + (now - b.at) * rate);
  b.at = now;
  if (b.tokens >= 1) { b.tokens -= 1; buckets.set(key, b); return 0; }
  buckets.set(key, b);
  return Math.max(1, Math.ceil((1 - b.tokens) / rate / 1000));
}

export function tooMany(wait: number, limit: Limit): string {
  return `Too many calls: this app may make ${limit.perMinute} a minute. Wait ${wait} s, then try again. Fewer, broader calls work better (raise limit, use timeline or changes).`;
}

/** Tests only. */
export function resetLimits(): void { buckets.clear(); }

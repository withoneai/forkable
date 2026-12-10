// One line per account on the Access screen, however many times the account was connected in One.
import type { ApiSource, SourceStatus } from "@/contract/api-types";

/** Best first: the status a person sees for an account read through several connections. */
const STATUS_RANK: SourceStatus[] = ["healthy", "syncing", "new", "paused", "awaiting_grant", "rate_limited", "degraded", "auth_needed", "grant_blocked", "error"];
const rank = (s: SourceStatus) => { const i = STATUS_RANK.indexOf(s); return i < 0 ? STATUS_RANK.length : i; };
export const NEEDS_SIGN_IN: SourceStatus[] = ["auth_needed", "grant_blocked"];

export type Account = { label: string; status: SourceStatus; items: number };
/**
 * One line per account, however many times it was connected in One. A person who connected the same
 * mailbox again keeps the old connection too, so one address can sit behind many sources: per kind of
 * thing read (a profile), the best of those sources speaks for the account and its count is used once;
 * the account's status is the worst of its kinds (Slack people fine, Slack messages failing: needs attention).
 */
export function accountsOf(platform: string, name: string, sources: ApiSource[]): Account[] {
  const byLabel = new Map<string, Map<string, ApiSource>>();
  for (const s of sources) {
    if (s.platform !== platform) continue;
    const label = !s.connectionLabel || s.connectionLabel === name || s.connectionLabel === platform || /^Waiting for /.test(s.connectionLabel) ? `${name} account` : s.connectionLabel;
    const kinds = byLabel.get(label) ?? new Map<string, ApiSource>();
    const best = kinds.get(s.profile.slug);
    if (!best || rank(s.health.status) < rank(best.health.status) || (s.health.status === best.health.status && s.health.itemCount > best.health.itemCount)) kinds.set(s.profile.slug, s);
    byLabel.set(label, kinds);
  }
  return [...byLabel].map(([label, kinds]) => {
    const list = [...kinds.values()];
    return { label, status: list.map((x) => x.health.status).sort((x, y) => rank(y) - rank(x))[0]!, items: list.reduce((n, x) => n + x.health.itemCount, 0) };
  }).sort((x, y) => x.label.localeCompare(y.label));
}


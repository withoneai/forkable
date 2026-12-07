// E-28: what a source's last error means, in one plain sentence. A provider's own words (its JSON,
// "The grant is gone", a `conn_mod_def::` action id) never reach a person or an agent's answer;
// they stay in `lastError.message`, which the app shows only under Details.
import type { SourceError } from "./contract.js";

export function plainSourceError(e: Pick<SourceError, "code" | "message"> | null | undefined, name: string): string {
  const m = e?.message ?? "";
  switch (e?.code) {
    case "unauthorized": case "token_expired": case "reconnect_required": case "insufficient_scope":
      return `${name} needs you to sign in again`;
    case "blocked_by_grant": case "not_connected":
      return `Searchable does not have access to ${name}`;
    case "rate_limited": case "plan_limit":
      return `${name} asked Searchable to slow down; it tries again by itself`;
    case "upstream_error":
      return `${name} did not answer; Searchable tries again on the next update`;
    case "invalid_profile": case "unresolved_action": case "invalid_fields":
      return `Searchable could not read some of ${name}`;
    default:
      if (/not in your grant|not allowed|blocked/i.test(m)) return `Searchable does not have access to ${name}`;
      if (/sign in|invalid_auth|token|revoked|expired|grant is gone|401/i.test(m)) return `${name} needs you to sign in again`;
      if (/rate|429|slow down/i.test(m)) return `${name} asked Searchable to slow down; it tries again by itself`;
      if (/timed? ?out|took too long|ETIMEDOUT|ECONNRESET|5\d\d/i.test(m)) return `${name} did not answer; Searchable tries again on the next update`;
      return `Searchable could not read ${name}; it tries again on the next update`;
  }
}

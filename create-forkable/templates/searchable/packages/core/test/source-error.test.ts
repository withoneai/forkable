// E-28: a source's error reaches a person or an agent as one plain sentence, never the provider's
// own words, JSON or action ids (those stay under Details).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { plainSourceError } from "../src/source-error.js";

const RAW = [
  { code: "internal", message: 'One answered 500: {"error":{"type":"server_error","message":"upstream exploded at conn_mod_def::GJ6RlEBZ5bQ::abc"}}' },
  { code: "internal", message: "The grant is gone" },
  { code: "upstream_error", message: "Fathom answered 502 for conn_mod_def::XyZ123::list" },
  { code: "unauthorized", message: "invalid_auth" },
  { code: "rate_limited", message: "429 Too Many Requests" },
  { code: "internal", message: "connect ETIMEDOUT 10.0.0.1:443" },
  { code: "blocked_by_grant", message: "conn_mod_def::Abc::def is not in your grant" },
] as const;

describe("plain source errors (E-28)", () => {
  it("never repeats the provider's words, ids or JSON", () => {
    for (const e of RAW) {
      const s = plainSourceError(e as never, "Fathom");
      assert.ok(!/conn_mod_def|[{}"]|grant is gone|\b\d{3}\b|ETIMEDOUT|invalid_auth/i.test(s), s);
      assert.ok(!/[–—!]/.test(s), `copy rules: ${s}`);
      assert.match(s, /Fathom/);
    }
  });
  it("says what happened", () => {
    assert.equal(plainSourceError(RAW[1] as never, "Fathom"), "Fathom needs you to sign in again");
    assert.equal(plainSourceError(RAW[4] as never, "Gmail"), "Gmail asked Searchable to slow down; it tries again by itself");
    assert.equal(plainSourceError(RAW[5] as never, "Gmail"), "Gmail did not answer; Searchable tries again on the next update");
    assert.equal(plainSourceError(null, "Gmail"), "Searchable could not read Gmail; it tries again on the next update");
  });
});

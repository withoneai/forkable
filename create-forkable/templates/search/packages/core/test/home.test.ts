// The Search home guard (home.ts) and the real-home watch (real-home-guard.mjs). Pure checks:
// nothing here writes to the real ~/.search; the refusals are asked of the functions directly.
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { assertHomeAllowed, HomeRefused, isRealSearchHome, realSearchHome, searchHome } from "../src/home.js";
import { diffRealHome, snapshotRealHome } from "../src/real-home-guard.mjs";

/** Runs fn with these env vars set (undefined unsets), then puts them back. */
function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try { return fn(); } finally { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
}

describe("search home guard", () => {
  const tmp = mkdtempSync(join(tmpdir(), "search-home-test-"));

  it("the real home comes from the account, not $HOME", () => {
    assert.equal(realSearchHome(), resolve(userInfo().homedir, ".search"));
    withEnv({ HOME: tmp }, () => assert.equal(realSearchHome(), resolve(userInfo().homedir, ".search")));
    assert.ok(isRealSearchHome(join(realSearchHome(), "agents")));
    assert.ok(!isRealSearchHome(tmp));
  });

  it("a test (SEARCH_SMOKE=1) is refused the real home, by SEARCH_HOME or by argument", () => {
    withEnv({ SEARCH_SMOKE: "1", SEARCH_HOME: realSearchHome() }, () => assert.throws(() => searchHome(), HomeRefused));
    withEnv({ SEARCH_SMOKE: "1", SEARCH_HOME: undefined }, () => assert.throws(() => searchHome(realSearchHome()), /A test reached the real Search home/));
    withEnv({ SEARCH_SMOKE: "1" }, () => assert.throws(() => assertHomeAllowed(realSearchHome()), HomeRefused));
  });

  it("a home that was asked for is used as is, never swapped for the default", () => {
    withEnv({ SEARCH_SMOKE: "1", SEARCH_HOME: tmp }, () => assert.equal(searchHome(), tmp));
    withEnv({ SEARCH_SMOKE: "1", SEARCH_HOME: undefined }, () => assert.equal(searchHome(join(tmp, "x")), join(tmp, "x")));
    withEnv({ SEARCH_HOME: "  " }, () => assert.throws(() => searchHome(), /set but empty/));
  });

  it("2026-12-03: a test agent home with the real Search home is refused for agent writes", () => {
    withEnv({ SEARCH_SMOKE: undefined, SEARCH_AGENT_HOME: tmp }, () => {
      assert.throws(() => assertHomeAllowed(realSearchHome(), { agentWrite: true }), /SEARCH_AGENT_HOME points the agents at/);
      assert.doesNotThrow(() => assertHomeAllowed(tmp, { agentWrite: true }));
    });
    // a person's own run (no test agent home, not a test) keeps using ~/.search
    withEnv({ SEARCH_SMOKE: undefined, SEARCH_AGENT_HOME: undefined }, () => assert.doesNotThrow(() => assertHomeAllowed(realSearchHome(), { agentWrite: true })));
  });

  it("the watch names what appeared or changed in a home", () => {
    const home = join(tmp, "watched");
    mkdirSync(join(home, "db"), { recursive: true });
    writeFileSync(join(home, "server.json"), "{}");
    const before = snapshotRealHome(home);
    writeFileSync(join(home, "db", "pg.log"), "x"); // the live database changes on its own: not reported
    writeFileSync(join(home, "server.json"), '{"pid":1}');
    mkdirSync(join(home, "agents"));
    writeFileSync(join(home, "agents", "codex-token.json"), "{}");
    writeFileSync(join(home, "agents.json"), "{}");
    assert.deepEqual(diffRealHome(before, snapshotRealHome(home)).sort(), ["new agents.json", "new agents/", "new agents/codex-token.json"]);
    rmSync(tmp, { recursive: true, force: true });
  });
});

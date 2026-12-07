// The Searchable home guard (home.ts) and the real-home watch (real-home-guard.mjs). Pure checks:
// nothing here writes to the real ~/.search; the refusals are asked of the functions directly.
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { adoptOldHome, assertHomeAllowed, defaultHomeUnder, followMovedHome, HomeRefused, isRealSearchHome, realSearchHome, searchHome } from "../src/home.js";
import { adoptLegacyEnv } from "../src/legacy-env.js";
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
    assert.equal(realSearchHome(), defaultHomeUnder(userInfo().homedir));
    withEnv({ HOME: tmp }, () => assert.equal(realSearchHome(), defaultHomeUnder(userInfo().homedir)));
    assert.ok(isRealSearchHome(resolve(userInfo().homedir, ".search")) && isRealSearchHome(resolve(userInfo().homedir, ".searchable")));
    assert.ok(isRealSearchHome(join(realSearchHome(), "agents")));
    assert.ok(!isRealSearchHome(tmp));
  });

  it("2026-12-07 rename: ~/.searchable by default, an existing ~/.search kept in place until then", () => {
    const base = join(tmp, "account");
    mkdirSync(base, { recursive: true });
    assert.equal(defaultHomeUnder(base), resolve(base, ".searchable"));
    mkdirSync(join(base, ".search"));
    assert.equal(defaultHomeUnder(base), resolve(base, ".search"));
    mkdirSync(join(base, ".searchable"));
    assert.equal(defaultHomeUnder(base), resolve(base, ".searchable"));
  });

  it("2026-12-07 rename: a default-home start moves ~/.search once, never under a test or while held", () => {
    const base = join(tmp, "mover");
    mkdirSync(join(base, ".search", "db"), { recursive: true });
    writeFileSync(join(base, ".search", "marker"), "x");
    assert.equal(adoptOldHome(base), null); // SEARCHABLE_SMOKE=1 here
    withEnv({ SEARCHABLE_SMOKE: undefined }, () => {
      writeFileSync(join(base, ".search", "db", "postmaster.pid"), `${process.pid}\n`);
      assert.match(adoptOldHome(base) ?? "", /Kept .* process \d+ is using it/);
      rmSync(join(base, ".search", "db", "postmaster.pid"));
      assert.match(adoptOldHome(base) ?? "", /moved your data/);
      assert.equal(adoptOldHome(base), null);
    });
    assert.equal(readFileSync(join(base, ".searchable", "marker"), "utf8"), "x");
    withEnv({ HOME: base }, () => assert.equal(followMovedHome(join(base, ".search")), resolve(base, ".searchable")));
    assert.equal(followMovedHome(join(tmp, "elsewhere")), resolve(tmp, "elsewhere"));
  });

  it("2026-12-07 rename: an old SEARCH_X setting is read as SEARCHABLE_X, a new one wins", () => {
    const env: NodeJS.ProcessEnv = { SEARCH_PORT: "1", SEARCH_HOME: "/old", SEARCHABLE_HOME: "/new" };
    adoptLegacyEnv(env);
    assert.equal(env.SEARCHABLE_PORT, "1");
    assert.equal(env.SEARCHABLE_HOME, "/new");
  });

  it("a test (SEARCHABLE_SMOKE=1) is refused the real home, by SEARCHABLE_HOME or by argument", () => {
    withEnv({ SEARCHABLE_SMOKE: "1", SEARCHABLE_HOME: realSearchHome() }, () => assert.throws(() => searchHome(), HomeRefused));
    withEnv({ SEARCHABLE_SMOKE: "1", SEARCHABLE_HOME: undefined }, () => assert.throws(() => searchHome(realSearchHome()), /A test reached the real Searchable home/));
    withEnv({ SEARCHABLE_SMOKE: "1" }, () => assert.throws(() => assertHomeAllowed(realSearchHome()), HomeRefused));
  });

  it("a home that was asked for is used as is, never swapped for the default", () => {
    withEnv({ SEARCHABLE_SMOKE: "1", SEARCHABLE_HOME: tmp }, () => assert.equal(searchHome(), tmp));
    withEnv({ SEARCHABLE_SMOKE: "1", SEARCHABLE_HOME: undefined }, () => assert.equal(searchHome(join(tmp, "x")), join(tmp, "x")));
    withEnv({ SEARCHABLE_HOME: "  " }, () => assert.throws(() => searchHome(), /set but empty/));
  });

  it("2026-12-03: a test agent home with the real Searchable home is refused for agent writes", () => {
    withEnv({ SEARCHABLE_SMOKE: undefined, SEARCHABLE_AGENT_HOME: tmp }, () => {
      assert.throws(() => assertHomeAllowed(realSearchHome(), { agentWrite: true }), /SEARCHABLE_AGENT_HOME points the agents at/);
      assert.doesNotThrow(() => assertHomeAllowed(tmp, { agentWrite: true }));
    });
    // a person's own run (no test agent home, not a test) keeps using ~/.search
    withEnv({ SEARCHABLE_SMOKE: undefined, SEARCHABLE_AGENT_HOME: undefined }, () => assert.doesNotThrow(() => assertHomeAllowed(realSearchHome(), { agentWrite: true })));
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

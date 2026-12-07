// E-12, E-13, E-14, E-22: the embedded Postgres says why it will not start, never signals a
// process that only borrowed its old pid, refuses a data folder from another major in plain
// words, and runs with memory settings scaled to the computer.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { bootDatabase, bundledPgMajor, liveEmbedded, PostgresStartError, tunedFlags } from "../src/db/boot.js";
import { newerVersion } from "../src/db/client.js";

const homes: string[] = [];
const home = () => { const h = mkdtempSync(join(process.env.SEARCHABLE_TEST_HOME ?? tmpdir(), "pgboot-")); homes.push(h); return h; };

describe("embedded Postgres boot (E-12, E-13, E-14, E-22)", () => {
  after(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });

  it("a data folder from another Postgres major gets a plain message with what to do", async () => {
    const h = home();
    mkdirSync(join(h, "db"), { recursive: true });
    const want = bundledPgMajor();
    assert.ok(want, "the bundled major is known");
    writeFileSync(join(h, "db", "PG_VERSION"), `${want! - 1}\n`);
    await assert.rejects(bootDatabase({ home: h, pgPort: 55690, forceKeyword: true }), (e: unknown) => {
      assert.ok(e instanceof PostgresStartError);
      assert.match(e.message, new RegExp(`made by Postgres ${want! - 1}, and this Searchable ships Postgres ${want}`));
      assert.match(e.message, /searchable export/);
      assert.match(e.message, /move the folder aside/);
      return true;
    });
  });

  it("a stale lock file whose pid is now another program: removed, and that program is left alone", async () => {
    const h = home();
    const dir = join(h, "db");
    mkdirSync(dir, { recursive: true });
    const decoy = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      writeFileSync(join(dir, "postmaster.pid"), `${decoy.pid}\n${dir}\n1700000000\n55691\n/tmp\nlocalhost\n`);
      const lines: string[] = [];
      assert.equal(liveEmbedded(dir, (l) => lines.push(l)), null);
      assert.equal(existsSync(join(dir, "postmaster.pid")), false, "the stale file is gone");
      assert.doesNotThrow(() => process.kill(decoy.pid!, 0), "the decoy is still running");
      assert.match(lines.join("\n"), /another program/);
    } finally { decoy.kill("SIGKILL"); }
  });

  it("memory settings scale with the computer and stay within bounds", () => {
    const at = (gb: number) => Object.fromEntries(tunedFlags(gb * 1024 ** 3).filter((_, i) => i % 2 === 1).map((kv) => kv.split("=")));
    assert.equal(at(2).shared_buffers, "256MB");
    assert.equal(at(16).shared_buffers, "1024MB");
    assert.equal(at(64).shared_buffers, "1024MB");
    assert.equal(at(4).maintenance_work_mem, "512MB");
    assert.equal(at(16).maintenance_work_mem, "1024MB");
    assert.equal(at(16).work_mem, "32MB");
  });

  it("compares pgvector versions", () => {
    assert.equal(newerVersion("0.8.7", "0.8.1"), true);
    assert.equal(newerVersion("0.8.1", "0.8.7"), false);
    assert.equal(newerVersion("0.10.0", "0.9.9"), true);
    assert.equal(newerVersion("0.8.7", "0.8.7"), false);
  });
});

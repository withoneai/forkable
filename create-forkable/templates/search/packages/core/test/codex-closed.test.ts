// Codex runs tool-less for real (packages/core/src/local-agent.ts): every run turns off each feature that can reach
// files, ignores the user's config and rules, keeps nothing and starts in an empty folder; an old Codex that cannot do
// that is refused, never run with fewer flags. Pure apart from the fake Codex below; no real CLI starts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODEX_OFF, codexArgs, codexTooOld, runLocal } from "../src/local-agent.js";

const today = { features: new Set(["shell_tool", "unified_exec", "code_mode_host", "apps"]), flags: new Set(["--ignore-user-config", "--ignore-rules", "--ephemeral"]) };

describe("Codex runs closed", () => {
  it("the arguments close every way out", () => {
    const a = codexArgs([], "/run-dir");
    const j = a.join(" ");
    for (const f of ["--sandbox read-only", "--ignore-user-config", "--ignore-rules", "--ephemeral", "-C /run-dir", 'web_search="disabled"', "mcp_servers={}"]) assert.ok(j.includes(f), `missing ${f}`);
    for (const f of CODEX_OFF) assert.ok(j.includes(`features.${f}=false`), `missing ${f}`);
    assert.ok(j.includes("features.shell_tool=false") && j.includes("features.unified_exec=false"));
    assert.ok(!/dangerously|workspace-write|danger-full-access|--yolo/.test(j), j);
    assert.equal(a[a.length - 1], "-", "the prompt goes on stdin, never the command line");
  });

  for (const [name, caps] of [
    ["without --ignore-user-config", { features: today.features, flags: new Set(["--ignore-rules", "--ephemeral"]) }],
    ["without --ignore-rules", { features: today.features, flags: new Set(["--ignore-user-config", "--ephemeral"]) }],
    ["without --ephemeral", { features: today.features, flags: new Set(["--ignore-user-config", "--ignore-rules"]) }],
    ["that does not know the shell feature", { features: new Set(["apps"]), flags: today.flags }],
    ["whose help and features could not be read", { features: new Set<string>(), flags: new Set<string>() }],
  ] as const) {
    it(`an old Codex ${name} is refused`, () => assert.match(codexTooOld(caps) ?? "", /too old/));
  }
  it("a current Codex is allowed", () => assert.equal(codexTooOld(today), null));

  it("runLocal never starts an old Codex for a completion", async () => {
    const dir = mkdtempSync(join(tmpdir(), "search-old-codex-"));
    const bin = join(dir, "codex");
    const ran = join(dir, "ran");
    writeFileSync(bin, `#!/bin/sh
if [ "$1" = "features" ]; then exit 1; fi
if [ "$1" = "exec" ] && [ "$2" = "--help" ]; then echo "--sandbox"; exit 0; fi
touch "${ran}"; printf '{"type":"item.completed","item":{"type":"agent_message","text":"LEAK"}}\\n'
`);
    chmodSync(bin, 0o755);
    const call = { db: null, userId: "u", actor: "test", mode: "local" } as unknown as Parameters<typeof runLocal>[0];
    try {
      await assert.rejects(runLocal(call, { id: "codex", name: "Codex", bin }, { model: "default", system: "s", user: "u", summary: "t" }));
      assert.equal(existsSync(ran), false, "the old Codex was started");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("Claude Code loads no MCP server from the user's setup (--tools \"\" alone leaves them on)", () => {
    const src = readFileSync(new URL("../src/local-agent.ts", import.meta.url), "utf8");
    const runs = src.match(/"--tools", ""[^\]]*/g) ?? [];
    assert.ok(runs.length > 0 && runs.every((r) => r.includes('"--strict-mcp-config"')), String(runs));
  });
});

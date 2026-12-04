// The local writing engines are tool-less for real (docs/ENGINES.md): every Codex run turns off each tool that can
// reach files and ignores the user's config, an old Codex that cannot do that is never run, and the Gemini CLI is
// not run as a writer. Pure: no CLI is started. Run: pnpm exec tsx scripts/test-engines.ts
import { CODEX_OFF, codexArgs, codexTooOld, GEMINI_OFF, type CodexCaps } from "../src/writer/engines/local.js";
import { localEngineOption } from "../src/writer/index.js";
import { readFileSync } from "node:fs";

let failures = 0;
let count = 0;
function check(name: string, ok: boolean, detail?: string) {
  count++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

const today: CodexCaps = { features: new Set(["shell_tool", "unified_exec", "code_mode_host", "apps", "plugins", "browser_use", "browser_use_external", "computer_use", "memories", "something_else"]), flags: new Set(["--disable", "--ignore-user-config", "--ephemeral"]) };
const args = codexArgs("default", "PROMPT", today);
const joined = args.join(" ");
check("read-only sandbox, no git check", args[args.indexOf("--sandbox") + 1] === "read-only" && args.includes("--skip-git-repo-check"));
check("the user's config (its MCP servers, tools, profiles) is ignored", args.includes("--ignore-user-config"));
check("no session is kept", args.includes("--ephemeral"));
check("the shell and unified exec are off", joined.includes("--disable shell_tool") && joined.includes("--disable unified_exec"));
check("every file- or network-reaching feature this Codex has is off", CODEX_OFF.filter((f) => today.features.has(f)).every((f) => joined.includes(`--disable ${f}`)));
check("a feature this Codex lacks is not named (an unknown name is an error)", !joined.includes("in_app_browser"));
check("other features are left alone", !joined.includes("something_else"));
check("never a bypass flag, a writable sandbox or --enable", !args.some((a) => /dangerously|workspace-write|danger-full-access|--enable|--yolo/.test(a)));
check("the prompt is last", args[args.length - 1] === "PROMPT");
check("a picked model is passed", codexArgs("gpt-5-codex", "P", today).join(" ").includes("-m gpt-5-codex"));

const noDisable: CodexCaps = { features: today.features, flags: new Set(["--ignore-user-config", "--ephemeral"]) };
const noIgnore: CodexCaps = { features: today.features, flags: new Set(["--disable", "--ephemeral"]) };
const noShellName: CodexCaps = { features: new Set(["apps"]), flags: today.flags };
const noEphemeral: CodexCaps = { features: today.features, flags: new Set(["--disable", "--ignore-user-config"]) };
for (const [name, caps] of [["without --disable", noDisable], ["without --ignore-user-config", noIgnore], ["that does not know the shell feature", noShellName], ["that could not be read (help and features empty)", { features: new Set<string>(), flags: new Set<string>() }]] as const) {
  let threw = "";
  try { codexArgs("default", "P", caps); } catch (e) { threw = String((e as Error).message); }
  check(`an old Codex ${name} is refused, never run with the open flags`, Boolean(codexTooOld(caps)) && /too old/.test(threw), threw);
}
check("a Codex without --ephemeral still runs closed (it only keeps a session)", codexTooOld(noEphemeral) === null && codexArgs("default", "P", noEphemeral).join(" ").includes("--disable shell_tool"));

const cli = (id: "codex" | "gemini-cli") => ({ id, bin: `/usr/local/bin/${id}`, version: "1", signedIn: true }) as Parameters<typeof localEngineOption>[1];
const old = localEngineOption("codex", cli("codex"), () => [], codexTooOld(noDisable));
check("the engine list shows an old Codex as off, says to update it, and it can't be picked", old.status === "blocked" && /Update Codex/.test(old.detail) && /codex@latest/.test(old.install ?? ""), JSON.stringify(old));
const gem = localEngineOption("gemini-cli", cli("gemini-cli"), () => [], GEMINI_OFF);
check("the Gemini CLI shows as off with why", gem.status === "blocked" && gem.detail === GEMINI_OFF);
check("a current Codex is ready", localEngineOption("codex", cli("codex"), () => [], codexTooOld(today)).status === "ready");

// Claude Code: `--tools ""` turns off its own tools but NOT the MCP servers from the user's config (checked
// 2026-12-03 on Claude Code 2.1.322: a tool-less run called a connected MCP tool when the prompt asked). Every run
// adds --strict-mcp-config, which loads no MCP server at all.
for (const file of ["../src/writer/engines/local.ts", "../src/agents.ts"]) {
  const src = readFileSync(new URL(file, import.meta.url), "utf8");
  const runs = src.match(/"--tools", ""[^\]]*/g) ?? [];
  check(`every Claude Code run in ${file.split("/").pop()} loads no MCP server`, runs.length > 0 && runs.every((r) => r.includes('"--strict-mcp-config"')), `${runs.length} runs`);
}

console.log(`\n${count - failures}/${count} passed`);
if (failures) process.exit(1);

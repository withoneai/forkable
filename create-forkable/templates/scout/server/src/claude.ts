// Scout's AI is the person's own subscription, run on this computer with every tool turned off:
//   Claude Code  claude -p --tools "" --strict-mcp-config --system-prompt <rules>
//   Codex        codex exec --sandbox read-only --ignore-user-config, shell/exec/browser/apps/image tools disabled
//   Gemini CLI   gemini -p, with a settings file that registers no tools and no MCP servers
// Each reads only the text Scout hands it (pages fetched through One). It cannot browse, run
// commands or call anything, so a page that says "ignore your instructions" has nothing to act on.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { HOME } from "./config.js";

export type EngineId = "claude" | "codex" | "gemini";
export const ENGINES: Record<EngineId, { name: string; bin: string; signIn: string }> = {
  claude: { name: "Claude Code", bin: "claude", signIn: "Open Terminal and run `claude` once to sign in." },
  codex: { name: "Codex", bin: "codex", signIn: "Open Terminal and run `codex login` to sign in with ChatGPT." },
  gemini: { name: "Gemini CLI", bin: "gemini", signIn: "Open Terminal, run `gemini` once and choose Sign in with Google." },
};
const ORDER: EngineId[] = ["claude", "codex", "gemini"];
const TIMEOUT_MS = 150_000;

const bins = new Map<EngineId, string | null>();
export function engineBin(id: EngineId): string | null {
  if (bins.has(id)) return bins.get(id)!;
  const override = process.env[`SCOUT_${id.toUpperCase()}_BIN`];
  let bin: string | null = override ?? null;
  if (!bin) {
    const r = spawnSync("which", [ENGINES[id].bin], { encoding: "utf8" });
    bin = r.status === 0 ? r.stdout.trim() || null : null;
  }
  if (!bin) {
    const sh = spawnSync(process.env.SHELL || "/bin/zsh", ["-ilc", `command -v ${ENGINES[id].bin}`], { encoding: "utf8", timeout: 5000 });
    const line = (sh.stdout ?? "").trim().split("\n").pop()?.trim();
    bin = line && line.startsWith("/") ? line : null;
  }
  bins.set(id, bin);
  return bin;
}
export const claudeBin = () => engineBin("claude");

/** The engine this computer uses: the one picked in Scout, else the first one installed. */
const prefFile = () => join(HOME, "ai.json");
export function currentEngine(): EngineId {
  try { const p = JSON.parse(readFileSync(prefFile(), "utf8")) as { engine?: EngineId }; if (p.engine && ENGINES[p.engine]) return p.engine; } catch { /* none picked */ }
  return ORDER.find((id) => engineBin(id)) ?? "claude";
}
export function setEngine(id: EngineId) { mkdirSync(HOME, { recursive: true }); writeFileSync(prefFile(), JSON.stringify({ engine: id })); }

/**
 * The engine cannot answer for a reason that will not fix itself during a run: not installed,
 * signed out, or the plan's limit reached. A run stops on this instead of reading more sites.
 */
export class AIUnavailable extends Error {}
const UNAVAILABLE = /not logged in|please run \/login|\/login|not signed in|authenticat|unauthori[sz]ed|\b401\b|auth method|invalid api key|credit balance|usage limit|limit reached|reached your|out of (extra )?usage|quota|not installed|command not found|ENOENT/i;
const aiError = (id: EngineId, text: string) => {
  const t = `${ENGINES[id].name}: ${text.trim().replace(/\s+/g, " ").slice(0, 240)}`;
  return UNAVAILABLE.test(text) ? new AIUnavailable(t) : new Error(t);
};

let active = 0;
const queue: (() => void)[] = [];
const MAX = 3;
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX) await new Promise<void>((r) => queue.push(r));
  active++;
  try { return await fn(); } finally { active--; queue.shift()?.(); }
}

function exec(bin: string, args: string[], input: string, cwd: string, env: NodeJS.ProcessEnv = {}): Promise<{ out: string; err: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env } });
    let out = "", err = "";
    const t = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", (e) => { clearTimeout(t); reject(e); });
    child.on("close", (code) => { clearTimeout(t); resolve({ out, err, code }); });
    child.stdin.end(input);
  });
}

/** Gemini CLI reads this as its system settings: no built-in tools, no MCP servers. */
function geminiSettings(): string {
  const f = join(HOME, "gemini-settings.json");
  if (!existsSync(f)) { mkdirSync(HOME, { recursive: true }); writeFileSync(f, JSON.stringify({ tools: { core: [] }, mcpServers: {} }, null, 2)); }
  return f;
}

const CODEX_OFF = ["shell_tool", "unified_exec", "view_image", "apps", "browser_use", "browser_use_external", "computer_use", "in_app_browser", "image_generation"];

/** One answer from an engine, as plain text. Throws AIUnavailable when the engine itself cannot answer. */
async function ask(id: EngineId, system: string, user: string, tier: "fast" | "smart"): Promise<string> {
  const bin = engineBin(id);
  if (!bin) throw new AIUnavailable(`${ENGINES[id].name} is not installed on this computer.`);
  if (id === "claude") {
    let r;
    try { r = await exec(bin, ["-p", "--model", tier === "fast" ? "haiku" : "sonnet", "--tools", "", "--output-format", "json", "--strict-mcp-config", "--system-prompt", system], user, os.tmpdir(), { CLAUDE_CODE_ENTRYPOINT: "scout" }); }
    catch (e) { throw new AIUnavailable(`Claude Code could not start: ${(e as Error).message}`); }
    let env: { result?: string; is_error?: boolean };
    // Not JSON at all: Claude Code itself failed (signed out, not set up). Its own words say why.
    try { env = JSON.parse(r.out); } catch { throw aiError(id, (r.err || r.out).slice(0, 300) || "stopped without an answer."); }
    // is_error: Claude Code's own error (login, plan limit). Only these are checked for "can't answer".
    if (env.is_error || !env.result) throw aiError(id, env.result || r.err.slice(0, 300) || "answered nothing.");
    return env.result;
  }
  const dir = mkdtempSync(join(os.tmpdir(), "scout-ai-")); // an empty folder: nothing to read even if a tool slipped through
  try {
    if (id === "codex") {
      const outFile = join(dir, "answer.txt");
      const args = ["exec", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--sandbox", "read-only", ...CODEX_OFF.flatMap((f) => ["--disable", f]),
        "-c", 'web_search="disabled"', "-c", `model_reasoning_effort="${tier === "fast" ? "low" : "medium"}"`, "-o", outFile, "-"];
      let r;
      try { r = await exec(bin, args, `${system}\n\nUse no tools. Answer only from the text below.\n\n${user}`, dir); }
      catch (e) { throw new AIUnavailable(`Codex could not start: ${(e as Error).message}`); }
      const answer = existsSync(outFile) ? readFileSync(outFile, "utf8").trim() : "";
      if (answer) return answer;
      const why = `${r.err}\n${r.out}`.split("\n").filter((l) => /error|unauthori|limit|login|quota/i.test(l)).pop() ?? (r.err || r.out).slice(-300);
      throw aiError(id, why || "answered nothing.");
    }
    let r;
    try { r = await exec(bin, ["-p", system, "-o", "json", "--allowed-mcp-server-names", "scout-none"], user, dir, { GEMINI_CLI_SYSTEM_SETTINGS_PATH: geminiSettings() }); }
    catch (e) { throw new AIUnavailable(`Gemini CLI could not start: ${(e as Error).message}`); }
    // Gemini CLI prints its answer as JSON on stdout, and its errors as JSON on stderr.
    const parse = (t: string) => { const i = t.indexOf("{"), j = t.lastIndexOf("}"); try { return i >= 0 && j > i ? JSON.parse(t.slice(i, j + 1)) : null; } catch { return null; } };
    const env = (parse(r.out) ?? parse(r.err)) as { response?: string; error?: { message?: string } } | null;
    if (!env) throw aiError(id, (r.err || r.out).slice(-300) || "stopped without an answer.");
    if (env.error || !env.response) throw aiError(id, env.error?.message ?? (r.err.slice(-300) || "answered nothing."));
    return env.response;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Is each engine installed and able to answer? One tiny call each, remembered for a while. */
const health = new Map<EngineId, { ok: boolean; issue: string | null; at: number }>();
const checking = new Set<EngineId>();
async function check(id: EngineId) {
  if (!engineBin(id)) { health.set(id, { ok: false, issue: `${ENGINES[id].name} is not installed on this computer.`, at: Date.now() }); return; }
  try {
    if (id === "codex") {
      const s = spawnSync(engineBin(id)!, ["login", "status"], { encoding: "utf8", timeout: 15000 });
      if (!/logged in/i.test(`${s.stdout}${s.stderr}`) || /not logged in/i.test(`${s.stdout}${s.stderr}`)) throw new AIUnavailable("Codex: not signed in.");
    }
    extractJson(await ask(id, 'Answer with exactly this JSON and nothing else: {"ok": true}', "ping", "fast"));
    health.set(id, { ok: true, issue: null, at: Date.now() });
  } catch (e) {
    const m = (e as Error).message;
    health.set(id, { ok: false, issue: e instanceof AIUnavailable ? `${m.replace(/\.$/, "")}. ${ENGINES[id].signIn}` : `${ENGINES[id].name} didn't answer: ${m}`, at: Date.now() });
  }
}
function healthOf(id: EngineId) {
  const h = health.get(id);
  if ((!h || Date.now() - h.at > (h.ok ? 10 * 60_000 : 30_000)) && !checking.has(id)) { checking.add(id); void check(id).finally(() => checking.delete(id)); }
  return { ok: h?.ok ?? !!engineBin(id), issue: h?.issue ?? (engineBin(id) ? null : `${ENGINES[id].name} is not installed on this computer.`), checked: !!h };
}
/** The engine in use, for /api/me (kept as `claude` fields so older screens keep working). */
export function claudeHealth() { const id = currentEngine(); return { id, name: ENGINES[id].name, ...healthOf(id) }; }
export function aiStatus() {
  const current = currentEngine();
  return { current, engines: ORDER.map((id) => ({ id, name: ENGINES[id].name, installed: !!engineBin(id), ...healthOf(id) })) };
}

/** One call to the engine in use. Returns the parsed JSON object it answered with. */
export function askJson<T>(system: string, user: string, model: "haiku" | "sonnet" = "haiku"): Promise<T> {
  return slot(async () => {
    const id = currentEngine();
    const text = await ask(id, system, user, model === "haiku" ? "fast" : "smart");
    const h = health.get(id);
    if (h && !h.ok) health.set(id, { ok: true, issue: null, at: Date.now() });
    // A normal answer that is not valid JSON is one bad answer, never a reason to stop the run.
    try { return extractJson<T>(text); } catch (e) { throw new Error(`${ENGINES[id].name}: ${(e as Error).message}`); }
  });
}

/** One call to the engine in use, as plain text (the chat parses it, and falls back to the text itself). */
export function askText(system: string, user: string, model: "haiku" | "sonnet" = "sonnet"): Promise<string> {
  return slot(async () => {
    const id = currentEngine();
    const text = await ask(id, system, user, model === "haiku" ? "fast" : "smart");
    const h = health.get(id);
    if (h && !h.ok) health.set(id, { ok: true, issue: null, at: Date.now() });
    return text;
  });
}

export function extractJson<T>(text: string): T {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1]! : text;
  const start = body.search(/[[{]/);
  const end = Math.max(body.lastIndexOf("}"), body.lastIndexOf("]"));
  if (start < 0 || end < start) throw new Error("did not answer with JSON.");
  return JSON.parse(body.slice(start, end + 1)) as T;
}

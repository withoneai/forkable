import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import os from "node:os";
import { cleanEnv } from "../../agents.js";
import type { Ctx, DetectedCli, Writer, WriterCompletion } from "../../contract.js";
import { ledger } from "../../ledger.js";

/** Runs a CLI tool-less with a hard timeout; `stdin` carries the prompt when the CLI reads it there. */
function exec(bin: string, args: string[], stdin?: string): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(bin, args, { timeout: TIMEOUT_MS, maxBuffer: 8e6, cwd: os.tmpdir(), env: cleanEnv(), killSignal: "SIGKILL" }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr ?? "").trim().split(/\r?\n/).pop() ?? "";
        reject(new Error(`${err.message}${detail ? `: ${detail}` : ""}`.slice(0, 500)));
        return;
      }
      resolve({ stdout: String(stdout) });
    });
    if (child.stdin) {
      if (stdin !== undefined) child.stdin.end(stdin);
      else child.stdin.end();
    }
  });
}

// The local engine: the coding agent already installed on this machine, run
// headless and tool-less. Drafts cost nothing extra on the user's own
// subscription. Never a bypass-permissions flag: the writer has no tools, so
// an email that says "run this command" has nothing to run.

export const TIMEOUT_MS = 120_000;

/** Draft model and the cheaper model for summaries, per CLI. "default" means: let the CLI choose. */
export const LOCAL_MODELS: Record<DetectedCli["id"], { draft: string; fast: string }> = {
  "claude-code": { draft: "sonnet", fast: "haiku" },
  codex: { draft: "default", fast: "default" },
  "gemini-cli": { draft: "default", fast: "default" },
};

interface RunResult { text: string; costUsd: number | null; model: string }

async function runClaude(bin: string, model: string, system: string, user: string): Promise<RunResult> {
  const args = ["-p", "--tools", "", "--strict-mcp-config", "--output-format", "json", "--system-prompt", system];
  if (model !== "default") args.splice(1, 0, "--model", model);
  const { stdout } = await exec(bin, args, user);
  const out = JSON.parse(stdout) as { result?: string; is_error?: boolean; total_cost_usd?: number; model?: string; modelUsage?: Record<string, unknown> };
  if (out.is_error) throw new Error(`Claude Code answered with an error: ${String(out.result ?? "").slice(0, 200)}`);
  const usedModel = out.modelUsage ? Object.keys(out.modelUsage)[0] : undefined;
  return { text: out.result ?? "", costUsd: typeof out.total_cost_usd === "number" ? out.total_cost_usd : null, model: usedModel ?? model };
}

interface ResultLine { result?: string; is_error?: boolean; total_cost_usd?: number; modelUsage?: Record<string, unknown> }

/** Same contract as runClaude, but reads the NDJSON stream line by line and hands text deltas to `onDelta` as they arrive. Still tool-less, still no bypass flag. */
async function runClaudeStream(bin: string, model: string, system: string, user: string, onDelta: (text: string) => void): Promise<RunResult> {
  const args = ["-p", "--tools", "", "--strict-mcp-config", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--system-prompt", system];
  if (model !== "default") args.splice(1, 0, "--model", model);
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { timeout: TIMEOUT_MS, cwd: os.tmpdir(), env: cleanEnv(), killSignal: "SIGKILL" });
    let resultLine: ResultLine | null = null;
    let stderrBuf = "";
    let settled = false;
    const rl = createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      if (!line.trim().startsWith("{")) return;
      let ev: { type?: string; event?: { type?: string; delta?: { type?: string; text?: string } } } & ResultLine;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.type === "stream_event" && ev.event?.type === "content_block_delta" && ev.event.delta?.type === "text_delta" && typeof ev.event.delta.text === "string") {
        onDelta(ev.event.delta.text);
      } else if (ev.type === "result") {
        resultLine = ev;
      }
    });
    child.stderr?.on("data", (d) => { stderrBuf += String(d); });
    child.on("error", (err) => { if (!settled) { settled = true; reject(err); } });
    child.on("close", () => {
      if (settled) return;
      settled = true;
      if (!resultLine) {
        const detail = stderrBuf.trim().split(/\r?\n/).pop() ?? "";
        reject(new Error(`Claude Code exited with no result${detail ? `: ${detail}` : ""}`.slice(0, 500)));
        return;
      }
      const r = resultLine as ResultLine;
      if (r.is_error) {
        reject(new Error(`Claude Code answered with an error: ${String(r.result ?? "").slice(0, 200)}`));
        return;
      }
      const usedModel = r.modelUsage ? Object.keys(r.modelUsage)[0] : undefined;
      resolve({ text: r.result ?? "", costUsd: typeof r.total_cost_usd === "number" ? r.total_cost_usd : null, model: usedModel ?? model });
    });
    child.stdin?.end(user);
  });
}

// ---- Codex, tool-less for real --------------------------------------------------------
// `--sandbox read-only` alone does NOT make Codex tool-less: it keeps a shell that can read any file on this computer
// (checked 2026-12-03 on codex-cli 0.167.0: an email could make a draft print a file by its absolute path). With the
// shell off it reached for a tool from the user's own config instead. So every Codex run turns off each tool that can
// reach files, ignores the user's config (its MCP servers, tools and profiles) and keeps no session. A Codex too old to
// do that is never run as a writer: it shows as unavailable with a line to update it. Never the open flags.

/** Codex features that can reach files or the network, turned off when this Codex has them (an unknown name is an error). */
export const CODEX_OFF = ["shell_tool", "unified_exec", "code_mode_host", "apps", "plugins", "browser_use", "browser_use_external", "computer_use", "in_app_browser", "memories"] as const;

export interface CodexCaps { features: Set<string>; flags: Set<string> }

/**
 * Why this Codex cannot run closed, in plain words, or null when it can. It needs `--disable` and `--ignore-user-config`
 * and must know the shell feature by name, or there is no way to be sure the shell is off. Pure.
 */
export function codexTooOld(caps: CodexCaps): string | null {
  if (!caps.flags.has("--disable") || !caps.flags.has("--ignore-user-config") || !caps.features.has("shell_tool")) {
    return "This Codex is too old for Remail to turn its shell off. Update Codex to use it.";
  }
  return null;
}

/** The arguments of one Codex run, given what this Codex supports. Throws when it cannot run closed. Pure. */
export function codexArgs(model: string, prompt: string, caps: CodexCaps): string[] {
  const old = codexTooOld(caps);
  if (old) throw new Error(old);
  const off = CODEX_OFF.filter((f) => caps.features.has(f)).flatMap((f) => ["--disable", f]);
  const args = ["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "--ignore-user-config", ...(caps.flags.has("--ephemeral") ? ["--ephemeral"] : []), ...off];
  if (model !== "default") args.push("-m", model);
  args.push(prompt);
  return args;
}

const codexCapsCache = new Map<string, Promise<CodexCaps>>();
/** What this Codex supports: its feature names (`codex features list`) and exec flags (`codex exec --help`). Cached per program. */
export function codexCaps(bin: string): Promise<CodexCaps> {
  let hit = codexCapsCache.get(bin);
  if (!hit) {
    const run = (args: string[]) => new Promise<string>((resolve) => {
      execFile(bin, args, { timeout: 15_000, maxBuffer: 2e6, cwd: os.tmpdir(), env: cleanEnv() }, (_err, stdout) => resolve(String(stdout ?? "")));
    });
    hit = (async () => {
      const features = new Set((await run(["features", "list"])).split(/\r?\n/).map((l) => l.trim().split(/\s+/)[0] ?? "").filter(Boolean));
      const help = await run(["exec", "--help"]);
      const flags = new Set(["--disable", "--ignore-user-config", "--ephemeral"].filter((f) => help.includes(f)));
      return { features, flags };
    })();
    codexCapsCache.set(bin, hit);
  }
  return hit;
}

async function runCodex(bin: string, model: string, system: string, user: string): Promise<RunResult> {
  const prompt = `${system}\n\n---\n\n${user}`;
  const args = codexArgs(model, prompt, await codexCaps(bin));
  const { stdout } = await exec(bin, args);
  let last: string | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const ev = JSON.parse(line) as { type?: string; item?: { type?: string; text?: string }; msg?: { type?: string; message?: string } };
      if (ev.type === "item.completed" && ev.item?.type === "agent_message" && typeof ev.item.text === "string") last = ev.item.text;
      else if (ev.msg?.type === "agent_message" && typeof ev.msg.message === "string") last = ev.msg.message;
    } catch {
      // not JSON: ignore
    }
  }
  if (last === null) throw new Error("Codex produced no agent message");
  return { text: last, costUsd: null, model };
}

/**
 * The Gemini CLI is not run as a writer. Version 0.59 has no flag that turns its file tools off, and in a prompt run its
 * read tools may not ask first, so an email could make it read a file. It could not be tested on this computer (not
 * signed in), so it stays off until a run shows it can be closed. See docs.
 */
export const GEMINI_OFF = "Remail cannot keep the Gemini CLI from reading files on this computer yet, so it does not use it.";

async function runGemini(_bin: string, _model: string, _system: string, _user: string): Promise<RunResult> {
  // Kept as a refusal, so nothing can reach the old `gemini -p <prompt> --output-format json` call by mistake.
  throw new Error(GEMINI_OFF);
}

export function localWriter(cli: { id: DetectedCli["id"]; bin: string }, model?: string): Writer {
  const draftModel = model ?? LOCAL_MODELS[cli.id].draft;
  return {
    engine: "local",
    provider: cli.id,
    model: draftModel,
    async complete(ctx: Ctx, input): Promise<WriterCompletion> {
      const started = Date.now();
      const w = this;
      let res: RunResult | null = null;
      let error: unknown = null;
      try {
        if (cli.id === "claude-code") {
          res = input.stream
            ? await runClaudeStream(cli.bin, w.model, input.system, input.user, input.stream)
            : await runClaude(cli.bin, w.model, input.system, input.user);
        } else if (cli.id === "codex") res = await runCodex(cli.bin, w.model, input.system, input.user);
        else res = await runGemini(cli.bin, w.model, input.system, input.user);
      } catch (e) {
        error = e;
      }
      const ms = Date.now() - started;
      const row = await ledger.record(ctx.db, {
        mailboxId: ctx.mailbox.id,
        userId: ctx.user.id,
        platform: cli.id,
        action: input.json ? "complete-json" : "complete",
        method: "EXEC",
        path: cli.bin,
        mode: "local",
        level: "read",
        status: error ? 0 : 200,
        ok: !error,
        blockedByGrant: false,
        refusal: null,
        engine: "local",
        model: res?.model ?? w.model,
        ms,
        summary: input.summary,
        note: error ? String((error as Error).message ?? error).split("\n")[0]!.slice(0, 300) : null,
        costUsd: res?.costUsd ?? null,
      });
      try {
        ctx.emit({ type: "ledger", row });
      } catch {
        // closed stream
      }
      if (error || !res) throw error ?? new Error("local writer failed");
      return { text: res.text, model: res.model, costUsd: res.costUsd, ms };
    },
  };
}

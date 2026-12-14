#!/usr/bin/env node
// scout: Scout's CLI and the MCP bridge for AI apps. It runs from your copy of the repo:
//
//   pnpm scout                    start Scout (same as pnpm dev) and open it
//   pnpm scout demo               the sample hunt (same as pnpm start): no sign-in, no keys, nothing saved
//   pnpm scout login              sign the CLI in, in your browser
//   pnpm scout hunts | hunt <id> | companies [words] | company <id> | people [words] | ask "..." | run <hunt>
//   pnpm scout install <claude-code|codex|cursor|claude-desktop>
//   pnpm scout mcp [--agent <name>]   stdio MCP bridge (AI apps run cli/bin/scout-mcp, which runs this)
//   pnpm scout status | logout | version
//
// You sign in with One; your leads stay in ~/.scout and nowhere else.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline";

/** The repo this CLI lives in. */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const VERSION = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).version;
const HOME = process.env.SCOUT_HOME ?? resolve(os.homedir(), ".scout");
const PORT = Number(process.env.SCOUT_PORT ?? 52390);
const BASE = `http://localhost:${PORT}`;
const TOKEN_FILE = resolve(HOME, "cli-token.json");
const AGENTS = ["claude-code", "codex", "cursor", "claude-desktop"];
const NOT_RUNNING = `Scout isn't running. Start it in your Scout folder (${root}) with: pnpm dev`;

const [cmd, ...rest] = process.argv.slice(2);
const VALUE_FLAGS = new Set(["--hunt", "--status", "--agent", "--limit"]);
const flag = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };
const has = (n) => rest.includes(n);
/** The words of a command, without its flags (and their values). */
const words = () => rest.filter((x, i) => !x.startsWith("--") && !VALUE_FLAGS.has(rest[i - 1])).join(" ").trim();
const out = (s) => process.stdout.write(`${s}\n`);
const err = (s) => process.stderr.write(`${s}\n`);
const die = (s, code = 1) => { err(s); process.exit(code); };

const healthy = async () => {
  try { const r = await fetch(`${BASE}/api/health`); if (!r.ok) return false; const j = await r.json(); return j.app ? j.app === "scout" : j.ok === true; } catch { return false; }
};
const readToken = (file = TOKEN_FILE) => { try { return JSON.parse(readFileSync(file, "utf8")).token ?? null; } catch { return null; } };
function writeSecret(file, obj) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(obj), { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* best effort */ }
}
async function apiCall(path, opt = {}, token = readToken()) {
  if (!(await healthy())) die(NOT_RUNNING, 4);
  if (!token) die("Not signed in. Run: pnpm scout login", 3);
  const r = await fetch(`${BASE}${path}`, { ...opt, headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(opt.headers ?? {}) } });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) die("Your Scout sign-in ended. Run: pnpm scout login", 3);
  if (!r.ok) die(j?.error?.message ?? `Scout answered ${r.status}`);
  return j;
}
const openBrowser = (url) => {
  if (process.env.SCOUT_NO_OPEN) return;
  const c = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const a = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try { spawn(c, a, { stdio: "ignore", detached: true }).unref(); } catch { /* print the link instead */ }
};

/** pnpm scout (or start): the same as pnpm dev in this repo. */
async function start() {
  if (await healthy()) { out(`Scout is already running: ${BASE}`); return; }
  run("pnpm", ["dev"]);
}

/** pnpm scout demo: the same as pnpm start (scripts/demo.mjs), the sample hunt on its own folder and ports. */
function demo() {
  run(process.execPath, [resolve(root, "scripts/demo.mjs"), ...rest]);
}

/** Runs a command in the repo with this terminal, and exits with its code. */
function run(command, args) {
  const child = spawn(command, args, { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  child.on("error", (e) => die(`Could not start ${command}: ${e.message}`));
  child.on("exit", (code) => process.exit(code ?? 0));
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
}

async function login() {
  if (!(await healthy())) die(NOT_RUNNING, 4);
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(12).toString("base64url");
  const code = await new Promise((resolveP, reject) => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname !== "/callback") { res.writeHead(404).end(); return; }
      const ok = u.searchParams.get("state") === state && u.searchParams.get("code");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><meta charset=utf-8><title>Scout</title><body style="font-family:Inter,system-ui;background:#F7F7F2;color:#0B0C0A;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><p style="font-size:18px;font-weight:600">${ok ? "The Scout CLI is signed in." : "That sign-in did not finish."}</p><p style="color:#57564F">${ok ? "You can close this tab and go back to your terminal." : "Run pnpm scout login again."}</p></div>`);
      srv.close();
      ok ? resolveP(u.searchParams.get("code")) : reject(new Error("The sign-in did not finish. Run pnpm scout login again."));
    });
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      const url = `${BASE}/cli/authorize?code_challenge=${challenge}&redirect_uri=${encodeURIComponent(`http://127.0.0.1:${port}/callback`)}&state=${state}`;
      out(`Opening your browser to sign in. If it does not open, visit:\n  ${url}`);
      openBrowser(url);
    });
    setTimeout(() => reject(new Error("Timed out waiting for the browser. Run pnpm scout login again.")), 5 * 60_000).unref();
  }).catch((e) => die(e.message));
  const r = await fetch(`${BASE}/api/cli/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, code_verifier: verifier, name: `Scout CLI on ${os.hostname()}` }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) die(j?.error?.message ?? "Sign-in failed.");
  writeSecret(TOKEN_FILE, { token: j.token });
  out(`Signed in. The token is in ${TOKEN_FILE} (only you can read it).`);
}

/** stdio MCP bridge: JSON-RPC lines in, Scout's /mcp answers out. */
async function mcp() {
  const agent = flag("--agent");
  if (agent && !AGENTS.includes(agent)) die(`Unknown agent: ${agent}`, 2);
  const token = agent ? readToken(resolve(HOME, "agents", `${agent}.json`)) : readToken();
  const reply = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  const rl = readline.createInterface({ input: process.stdin });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg; try { msg = JSON.parse(line); } catch { reply({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); continue; }
    const id = Array.isArray(msg) ? null : msg.id;
    if (!token) { if (id !== undefined) reply({ jsonrpc: "2.0", id, error: { code: -32001, message: "Scout is not signed in for this app. Open Scout, then Agents and CLI, and press Connect (or run pnpm scout login)." } }); continue; }
    if (!(await healthy())) { if (id !== undefined) reply({ jsonrpc: "2.0", id, error: { code: -32002, message: NOT_RUNNING } }); continue; }
    try {
      const r = await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(msg) });
      if (r.status === 202) continue;
      reply(await r.json());
    } catch (e) { if (id !== undefined) reply({ jsonrpc: "2.0", id, error: { code: -32603, message: String(e?.message ?? e) } }); }
  }
}

/** One of Scout's MCP tools, for the app commands. Errors from the tool exit 1. */
const tool = async (name, args = {}) => {
  const r = await apiCall("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  if (r.error) die(r.error.message);
  const text = r.result.content.map((c) => c.text).join("\n");
  if (r.result.isError) die(text);
  return text;
};
const opt = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ""));

const HELP = `Scout ${VERSION}: find companies that fit, and the people to talk to.
Run it from your Scout folder with pnpm scout <command>.

  pnpm scout                          start Scout (same as pnpm dev)
  pnpm scout demo                     the sample hunt (same as pnpm start): no sign-in, no keys
  pnpm scout login                    sign the CLI in (your browser)
  pnpm scout hunts                    your hunts, with what each found
  pnpm scout hunt <id> [--all]        one hunt: companies, column values and people
  pnpm scout companies [words] [--hunt <id>] [--status passed|unclear|left_out|any]
  pnpm scout company <id>             one company, with quotes and people
  pnpm scout people [words] [--hunt <id>] [--with-email]
                                      people across all hunts, by name, title or company
  pnpm scout ask "<question>" [--hunt <id>]
                                      Scout's chat, with sources (newest hunt by default)
  pnpm scout run <hunt id>            find more companies (spends your app calls and AI usage)
  pnpm scout install <claude-code|codex|cursor|claude-desktop>
                                      add Scout to an AI app (same as Connect in Scout)
  pnpm scout mcp [--agent <name>]     MCP over stdio (AI apps run cli/bin/scout-mcp)
  pnpm scout status | logout | version

Add --limit <n> to hunt, companies and people. Exit codes: 0 ok, 1 error, 2 usage, 3 not signed in, 4 Scout not running.`;

const limit = flag("--limit") ? Number(flag("--limit")) : undefined;
switch (cmd) {
  case undefined: case "start": await start(); break;
  case "demo": demo(); break;
  case "login": await login(); break;
  case "logout": { const t = readToken(); if (t && (await healthy())) await fetch(`${BASE}/api/cli/logout`, { method: "POST", headers: { authorization: `Bearer ${t}` } }).catch(() => {}); rmSync(TOKEN_FILE, { force: true }); out("Signed out."); break; }
  case "mcp": await mcp(); break;
  case "hunts": out(await tool("list_hunts")); break;
  case "hunt": { const id = words(); if (!id) die("Usage: pnpm scout hunt <id> [--all]", 2); out(await tool("get_hunt", opt({ hunt_id: id, include: has("--all") ? "all" : undefined, limit }))); break; }
  case "companies": out(await tool("search_companies", opt({ query: words(), hunt_id: flag("--hunt"), status: flag("--status"), limit }))); break;
  case "company": { const id = words(); if (!id) die("Usage: pnpm scout company <id>", 2); out(await tool("get_company", { company_id: id })); break; }
  case "people": out(await tool("search_people", opt({ query: words(), hunt_id: flag("--hunt"), with_email: has("--with-email") || undefined, limit }))); break;
  case "ask": { const qy = words(); if (!qy) die("Usage: pnpm scout ask \"<question>\" [--hunt <id>]", 2); out(await tool("ask", opt({ question: qy, hunt_id: flag("--hunt") }))); break; }
  case "run": { const id = words(); if (!id) die("Usage: pnpm scout run <hunt id>   (pnpm scout hunts shows the ids)", 2); out(await tool("run_hunt", { hunt_id: id })); break; }
  case "install": { const a = rest[0]; if (!AGENTS.includes(a)) die(`Usage: pnpm scout install <${AGENTS.join("|")}>`, 2); if (!readToken()) await login(); const r = await apiCall(`/api/agents/${a}/install`, { method: "POST" }); out(r.message); if (!r.ok) process.exit(1); break; }
  case "status": { const up = await healthy(); out(`Scout ${VERSION} · ${up ? `running on ${BASE}` : "not running"} · CLI ${readToken() ? "signed in" : "not signed in"} · data in ${HOME}`); break; }
  case "--version": case "-v": case "version": out(VERSION); break;
  case "help": case "--help": case "-h": out(HELP); break;
  default: err(`Unknown command: ${cmd}\n`); out(HELP); process.exit(2);
}

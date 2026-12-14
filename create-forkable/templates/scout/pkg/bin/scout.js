#!/usr/bin/env node
// scout: Scout on your own computer, its CLI, and the MCP bridge for AI apps.
//
//   npx @krishp/scout             start Scout (server + its own Postgres in ~/.scout) and open it
//   scout demo                    the sample hunt: no sign-in, no keys, a throwaway folder (never ~/.scout)
//   scout login                   sign the CLI in, in your browser
//   scout hunts | hunt <id> | companies [words] | company <id> | people [words] | ask "..." | run <hunt>
//   scout install <claude-code|codex|cursor|claude-desktop>
//   scout mcp [--agent <name>]    stdio MCP bridge (what AI apps run)
//   scout status | logout | --version
//
// You sign in with One; your leads stay in ~/.scout and nowhere else.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, "..");
const PKG_JSON = JSON.parse(readFileSync(resolve(pkg, "package.json"), "utf8"));
const VERSION = PKG_JSON.version;
/** The npm name, from package.json (server/src/npm.ts and ui/src/lib/npm.ts hold the same name). */
const NAME = PKG_JSON.name;
const HOME = process.env.SCOUT_HOME ?? resolve(os.homedir(), ".scout");
const PORT = Number(process.env.SCOUT_PORT ?? 52390);
const BASE = `http://localhost:${PORT}`;
const TOKEN_FILE = resolve(HOME, "cli-token.json");
const AGENTS = ["claude-code", "codex", "cursor", "claude-desktop"];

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
  if (!(await healthy())) die(`Scout isn't running. Start it with: npx ${NAME}`, 4);
  if (!token) die("Not signed in. Run: scout login", 3);
  const r = await fetch(`${BASE}${path}`, { ...opt, headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...(opt.headers ?? {}) } });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) die("Your Scout sign-in ended. Run: scout login", 3);
  if (!r.ok) die(j?.error?.message ?? `Scout answered ${r.status}`);
  return j;
}
const openBrowser = (url) => {
  if (process.env.SCOUT_NO_OPEN) return;
  const c = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const a = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try { spawn(c, a, { stdio: "ignore", detached: true }).unref(); } catch { /* print the link instead */ }
};

async function start() {
  const [major] = process.versions.node.split(".").map(Number);
  if (major < 20) die(`Scout needs Node 20 or newer. You have ${process.version}. Get it at https://nodejs.org`);
  if (await healthy()) { out(`Scout is already running: ${BASE}`); openBrowser(BASE); return; }
  process.env.SCOUT_PORT = String(PORT);
  process.env.SCOUT_ROOT ??= pkg;
  process.env.SCOUT_UI_DIST ??= resolve(pkg, "dist/ui");
  process.env.SCOUT_UI_URL ??= BASE;
  process.env.SCOUT_BIN ??= fileURLToPath(import.meta.url);
  const found = (b) => { try { execFileSync(process.platform === "win32" ? "where" : "which", [b], { stdio: "ignore" }); return true; } catch { return false; } };
  const ai = ["claude", "codex", "gemini"].filter(found);
  out("\n  Scout: find companies and the people to talk to, on your own accounts.\n");
  if (!ai.length) out("  ! Scout needs an AI on this computer to read sites and judge fit. Install one and sign in:\n    Claude Code  npm install -g @anthropic-ai/claude-code   then run `claude`\n    Codex        npm install -g @openai/codex               then run `codex login`\n    Gemini CLI   npm install -g @google/gemini-cli          then run `gemini`\n");
  else out(`  AI found: ${ai.map((a) => ({ claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI" })[a]).join(", ")} (pick one at the bottom left in Scout)\n`);
  await import(resolve(pkg, "dist/server.js"));
  for (let i = 0; i < 120 && !(await healthy()); i++) await new Promise((r) => setTimeout(r, 250));
  out(`\n  Open ${BASE}  (Ctrl+C to stop)\n  Your data: ${HOME}\n  In another terminal: scout login, then scout hunts\n`);
  openBrowser(BASE);
}

/**
 * scout demo: the sample hunt, keyless. No sign-in, no One calls, read only. Its own throwaway
 * folder (removed on exit) and its own ports, so it runs next to your real Scout.
 */
async function demo() {
  const [major] = process.versions.node.split(".").map(Number);
  if (major < 20) die(`Scout needs Node 20 or newer. You have ${process.version}. Get it at https://nodejs.org`);
  const port = Number(process.env.SCOUT_DEMO_PORT ?? 52399);
  const base = `http://localhost:${port}`;
  const home = mkdtempSync(resolve(os.tmpdir(), "scout-demo-"));
  if (home === resolve(os.homedir(), ".scout")) die("The demo never uses ~/.scout.");
  // the server's own shutdown stops its Postgres and then exits; the folder goes after that
  process.on("exit", () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ } });
  Object.assign(process.env, {
    SCOUT_DEMO: "1", SCOUT_CONNECT: "off", SCOUT_HOME: home, SCOUT_PORT: String(port),
    SCOUT_PG_PORT: String(process.env.SCOUT_DEMO_PG_PORT ?? 55499), SCOUT_UI_URL: base,
    SCOUT_ROOT: pkg, SCOUT_UI_DIST: resolve(pkg, "dist/ui"), SCOUT_BIN: fileURLToPath(import.meta.url),
  });
  const up = async () => { try { return (await fetch(`${base}/api/health`)).ok; } catch { return false; } };
  if (await up()) die(`Something already answers on port ${port}. Stop it, or set SCOUT_DEMO_PORT.`);
  await import(resolve(pkg, "dist/server.js"));
  for (let i = 0; i < 120 && !(await up()); i++) await new Promise((r) => setTimeout(r, 250));
  out(`\n  Scout sample hunt: ${base}\n  Real companies from a dated hunt, read only, no keys. Ctrl+C to stop (the sample's folder is removed).\n`);
  openBrowser(`${base}/api/sample/open`);
}

async function login() {
  if (!(await healthy())) die(`Scout isn't running. Start it with: npx ${NAME}`, 4);
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(12).toString("base64url");
  const code = await new Promise((resolveP, reject) => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname !== "/callback") { res.writeHead(404).end(); return; }
      const ok = u.searchParams.get("state") === state && u.searchParams.get("code");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><meta charset=utf-8><title>Scout</title><body style="font-family:Inter,system-ui;background:#F7F7F2;color:#0B0C0A;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><p style="font-size:18px;font-weight:600">${ok ? "The Scout CLI is signed in." : "That sign-in did not finish."}</p><p style="color:#57564F">${ok ? "You can close this tab and go back to your terminal." : "Run scout login again."}</p></div>`);
      srv.close();
      ok ? resolveP(u.searchParams.get("code")) : reject(new Error("The sign-in did not finish. Run scout login again."));
    });
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      const url = `${BASE}/cli/authorize?code_challenge=${challenge}&redirect_uri=${encodeURIComponent(`http://127.0.0.1:${port}/callback`)}&state=${state}`;
      out(`Opening your browser to sign in. If it does not open, visit:\n  ${url}`);
      openBrowser(url);
    });
    setTimeout(() => reject(new Error("Timed out waiting for the browser. Run scout login again.")), 5 * 60_000).unref();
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
    if (!token) { if (id !== undefined) reply({ jsonrpc: "2.0", id, error: { code: -32001, message: "Scout is not signed in for this app. Open Scout, then Agents and CLI, and press Connect (or run scout login)." } }); continue; }
    if (!(await healthy())) { if (id !== undefined) reply({ jsonrpc: "2.0", id, error: { code: -32002, message: `Scout isn't running. Start it with: npx ${NAME}` } }); continue; }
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

  scout                          start Scout and open it in your browser
  scout demo                     the sample hunt: no sign-in, no keys, nothing saved
  scout login                    sign the CLI in (your browser)
  scout hunts                    your hunts, with what each found
  scout hunt <id> [--all]        one hunt: companies, column values and people
  scout companies [words] [--hunt <id>] [--status passed|unclear|left_out|any]
  scout company <id>             one company, with quotes and people
  scout people [words] [--hunt <id>] [--with-email]
                                 people across all hunts, by name, title or company
  scout ask "<question>" [--hunt <id>]
                                 Scout's chat, with sources (newest hunt by default)
  scout run <hunt id>            find more companies (spends your app calls and AI usage)
  scout install <claude-code|codex|cursor|claude-desktop>
  scout mcp [--agent <name>]     MCP over stdio (what AI apps run)
  scout status | logout | --version

Add --limit <n> to hunt, companies and people. Exit codes: 0 ok, 1 error, 2 usage, 3 not signed in, 4 Scout not running.`;

const limit = flag("--limit") ? Number(flag("--limit")) : undefined;
switch (cmd) {
  case undefined: case "start": await start(); break;
  case "demo": await demo(); break;
  case "login": await login(); break;
  case "logout": { const t = readToken(); if (t && (await healthy())) await fetch(`${BASE}/api/cli/logout`, { method: "POST", headers: { authorization: `Bearer ${t}` } }).catch(() => {}); rmSync(TOKEN_FILE, { force: true }); out("Signed out."); break; }
  case "mcp": await mcp(); break;
  case "hunts": out(await tool("list_hunts")); break;
  case "hunt": { const id = words(); if (!id) die("Usage: scout hunt <id> [--all]", 2); out(await tool("get_hunt", opt({ hunt_id: id, include: has("--all") ? "all" : undefined, limit }))); break; }
  case "companies": out(await tool("search_companies", opt({ query: words(), hunt_id: flag("--hunt"), status: flag("--status"), limit }))); break;
  case "company": { const id = words(); if (!id) die("Usage: scout company <id>", 2); out(await tool("get_company", { company_id: id })); break; }
  case "people": out(await tool("search_people", opt({ query: words(), hunt_id: flag("--hunt"), with_email: has("--with-email") || undefined, limit }))); break;
  case "ask": { const qy = words(); if (!qy) die("Usage: scout ask \"<question>\" [--hunt <id>]", 2); out(await tool("ask", opt({ question: qy, hunt_id: flag("--hunt") }))); break; }
  case "run": { const id = words(); if (!id) die("Usage: scout run <hunt id>   (scout hunts shows the ids)", 2); out(await tool("run_hunt", { hunt_id: id })); break; }
  case "install": { const a = rest[0]; if (!AGENTS.includes(a)) die(`Usage: scout install <${AGENTS.join("|")}>`, 2); const r = await apiCall(`/api/agents/${a}/install`, { method: "POST" }); out(r.message); if (!r.ok) process.exit(1); break; }
  case "status": { const up = await healthy(); out(`Scout ${VERSION} · ${up ? `running on ${BASE}` : "not running"} · CLI ${readToken() ? "signed in" : "not signed in"} · data in ${HOME}`); break; }
  case "--version": case "-v": case "version": out(VERSION); break;
  case "help": case "--help": case "-h": out(HELP); break;
  default: err(`Unknown command: ${cmd}\n`); out(HELP); process.exit(2);
}

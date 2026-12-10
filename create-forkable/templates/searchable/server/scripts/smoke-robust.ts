// Robustness smoke (audit A, item 6): what an agent sees when things go wrong, through the
// real stdio bridge (cli/bin/searchable-mcp) on a temp home and its own ports. An access token
// that expires mid-session, a sign-in revoked mid-session, the server down and back, two
// agents at once, a 5 MB item, a tool that runs past its time limit, and the calls-a-minute
// limits on /mcp and on REST bearers.
//
//   pnpm --filter @searchable/server exec tsx scripts/smoke-robust.ts
//   SMOKE_PORT / SMOKE_PG_PORT move it off the defaults (52384 / 55458).

// Must stay the first import: fails the run if it touches the repo's Connect ask or .env.
import "@searchable/core/test-guard";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { sql } from "drizzle-orm";
import { FETCH_DEFAULT_CHARS, FETCH_MAX_CHARS } from "../src/mcp.js";

const PORT = Number(process.env.SMOKE_PORT ?? 52384);
const PG_PORT = Number(process.env.SMOKE_PG_PORT ?? 55458);
const home = mkdtempSync(join(tmpdir(), "search-smoke-robust-"));
process.env.SEARCHABLE_MCP_PER_MINUTE = "600";
const { startServer } = await import("../src/node.js");
const { resetLimits } = await import("../src/rate-limit.js");

let failures = 0, passed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail !== undefined ? `  (${typeof detail === "string" ? detail : JSON.stringify(detail)?.slice(0, 400)})` : ""}`);
};
const envFor = () => ({ CONNECT: "own" as const, HOME: home, PORT, PG_PORT, SECRETS: "file" as const, ENV_DIR: home, UI_URL: undefined, ONE_CLIENT_ID: undefined, PUBLIC_URL: `http://localhost:${PORT}` });
let server = await startServer({ env: envFor(), serveUi: false, startScheduler: false, log: () => {} });
const base = `http://localhost:${PORT}`;
const ROOT = server.env.ROOT;
const LAUNCHER = join(ROOT, "cli", "bin", "searchable-mcp");

/** An agent's sample sign-in, written where the bridge reads it (the `install --sample` path). */
async function signIn(as: string): Promise<void> {
  const r = await fetch(`${base}/api/v1/agents/${as}/sample-sign-in`, { method: "POST" });
  const t = await r.json() as Record<string, unknown>;
  mkdirSync(join(home, "agents"), { recursive: true });
  writeFileSync(join(home, "agents", `${as}-token.json`), JSON.stringify({ server: base, ...t }), { mode: 0o600 });
}
async function bridge(as: string): Promise<Client> {
  const c = new Client({ name: `robust-${as}`, version: "0" });
  await c.connect(new StdioClientTransport({ command: LAUNCHER, args: ["--server", base, "--as", as, "--home", home], env: { ...process.env, SEARCHABLE_NODE: process.execPath, SEARCHABLE_NO_OPEN: "1" } as Record<string, string>, stderr: "pipe" }));
  return c;
}
type R = { content: { type: string; text: string }[]; structuredContent?: any; isError?: boolean };
const call = (c: Client, name: string, args: Record<string, unknown>) => c.callTool({ name, arguments: args }) as Promise<R>;
const text = (r: R) => r.content.map((x) => x.text).join("\n");

try {
  await signIn("claude-code");
  await signIn("codex");
  const a = await bridge("claude-code");
  let r = await call(a, "search", { query: "globex", limit: 2 });
  check("baseline: a search through the bridge", !r.isError && r.structuredContent?.results?.length === 2, text(r).slice(0, 200));

  // an access token that expires mid-session: the bridge refreshes and the call goes through
  await server.deps.db.execute(sql`update oauth_tokens set expires_at = now() - interval '1 minute' where kind = 'access' and revoked_at is null`);
  r = await call(a, "list_sources", {});
  check("an access token that expired mid-session is refreshed by the bridge, the call answers", !r.isError && /^As of /.test(text(r)), text(r).slice(0, 200));

  // the server down, then back: a clear message while down, the same session works after
  await server.stop();
  r = await call(a, "search", { query: "globex" });
  check("server down: says Searchable is not running and how to start it", r.isError === true && /not running/.test(text(r)) && /pnpm dev/.test(text(r)), text(r));
  server = await startServer({ env: envFor(), serveUi: false, startScheduler: false, log: () => {} });
  r = await call(a, "search", { query: "globex", limit: 1 });
  check("server back: the same bridge session answers again, no restart", !r.isError && r.structuredContent?.results?.length === 1, text(r).slice(0, 200));

  // two agents at once
  const b = await bridge("codex");
  const many = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 3 ? call(i % 2 ? a : b, "search", { query: "globex initech umbrella".split(" ")[i % 3], limit: 3 }) : call(i % 2 ? a : b, "list_sources", {}))));
  check("two agents at once: 12 calls in parallel, none fails", many.every((x) => !x.isError), many.filter((x) => x.isError).map(text));

  // a 5 MB item: fetch comes in parts with the next offset, quickly; search stays small
  const big = "Globex mega export line. ".repeat(210_000);
  const [some] = (await server.deps.db.execute(sql`select id from items where kind = 'doc' limit 1`)).rows as { id: string }[];
  await server.deps.db.execute(sql`update items set body = ${big} where id = ${some!.id}`);
  let t0 = Date.now();
  r = await call(a, "fetch", { id: some!.id });
  const ms = Date.now() - t0;
  check(`a 5 MB item: fetch returns one part, truncated, with the next offset (${ms} ms)`, !r.isError && r.structuredContent?.truncated === true && r.structuredContent.nextOffset === FETCH_DEFAULT_CHARS && JSON.stringify(r).length < 30_000 && ms < 5000, { ms, size: JSON.stringify(r).length });
  r = await call(a, "fetch", { id: some!.id, max_chars: 10_000_000 });
  check(`a max_chars over the cap is cut to ${FETCH_MAX_CHARS.toLocaleString("en-US")}, not an error`, !r.isError && r.structuredContent?.text?.length === FETCH_MAX_CHARS, r.structuredContent?.text?.length);
  t0 = Date.now();
  r = await call(a, "search", { query: "mega export", limit: 5 });
  check(`searching the 5 MB item stays small (${Date.now() - t0} ms)`, !r.isError && JSON.stringify(r).length < 30_000, JSON.stringify(r).length);

  // a sign-in revoked mid-session: says what to do, no stack trace
  await server.deps.db.execute(sql`update oauth_tokens set revoked_at = now() where client_id in (select client_id from oauth_clients where client_name = 'Searchable for Codex')`);
  r = await call(b, "search", { query: "globex" });
  check("a sign-in revoked mid-session: press Connect again in Searchable, Agents", r.isError === true && /Agents/.test(text(r)) && /Connect/.test(text(r)), text(r));
  await b.close();
  await a.close();
  await server.stop();

  // a tool past its time limit, and the calls-a-minute limits: a server with small numbers
  process.env.SEARCHABLE_TOOL_TIMEOUT_S = "0.001";
  process.env.SEARCHABLE_MCP_PER_MINUTE = "6";
  process.env.SEARCHABLE_API_PER_MINUTE = "6";
  resetLimits();
  const rl = await import("../src/rate-limit.js");
  rl.MCP_LIMIT.perMinute = 6; rl.MCP_LIMIT.burst = 3; rl.API_LIMIT.perMinute = 6; rl.API_LIMIT.burst = 3;
  server = await startServer({ env: envFor(), serveUi: false, startScheduler: false, log: () => {} });
  await signIn("claude-code");
  const c = await bridge("claude-code");
  r = await call(c, "ask", { question: "Where are we with Globex?" });
  check("a tool past its time limit stops with what to try instead", r.isError === true && /took longer than/.test(text(r)) && /search and fetch/.test(text(r)), text(r));
  delete process.env.SEARCHABLE_TOOL_TIMEOUT_S;
  const burst = [];
  for (let i = 0; i < 6; i++) burst.push(await call(c, "list_sources", {}));
  const limited = burst.filter((x) => x.isError && /Too many calls/.test(text(x)));
  check("MCP: past the calls a minute, a plain message with how long to wait", limited.length >= 2 && /Wait \d+ s/.test(text(limited[0]!)), burst.map((x) => (x.isError ? text(x).slice(0, 60) : "ok")));
  await c.close();
  // REST: a bearer past its limit gets 429 with Retry-After
  // an agent sign-in is bound to /mcp, so the REST one is issued for /api/v1
  const { issueAgentSignIn } = await import("../src/oauth.js");
  const { SAMPLE_USER } = await import("../src/sample.js");
  const rest = await issueAgentSignIn(server.deps, SAMPLE_USER, { agentId: "claude-code", clientName: "Robust REST", resource: `${base}/api/v1` });
  const codes: number[] = []; let retry: string | null = null, body = "";
  for (let i = 0; i < 6; i++) {
    const res = await fetch(`${base}/api/v1/search?q=globex&limit=1`, { headers: { authorization: `Bearer ${rest.tokens.access_token}` } });
    codes.push(res.status);
    if (res.status === 429) { retry = res.headers.get("retry-after"); body = await res.text(); } else await res.text();
  }
  check("REST: a bearer past its limit gets 429 with Retry-After and what to do", codes.includes(429) && !!retry && /Too many calls/.test(body), { codes, retry, body: body.slice(0, 160) });
} catch (e) {
  failures++;
  console.log(`FAIL crashed: ${(e as Error).stack}`);
} finally {
  await server.stop().catch(() => {});
  rmSync(home, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed, ${passed} passed` : `\nall ${passed} passed`);
process.exit(failures ? 1 : 0);

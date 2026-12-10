// Log smoke (E-41): timestamps, repeats folded once a minute with a count, a failed query's
// parameters never logged, and no token, query or item text in a real server's log after a
// sign-in, searches, an OAuth sign-in and a failing request. Tmp SEARCHABLE_HOME, own ports.
//
//   SMOKE_PORT=52462 SMOKE_PG_PORT=55604 pnpm --filter @searchable/server exec tsx scripts/smoke-log.ts

import "@searchable/core/test-guard";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { sql } from "drizzle-orm";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { LOG_FILE, makeLogger, rotatingFile, scrub } from "../src/log.js";
import { startServer } from "../src/node.js";

let failures = 0, passed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail !== undefined ? `  (${typeof detail === "string" ? detail : JSON.stringify(detail)?.slice(0, 400)})` : ""}`);
};

// 0. the log file (E-41): 0600 in a 0700 folder, rotated at the cap, never more than `keep` files
{
  const dir = mkdtempSync(join(tmpdir(), "search-smoke-logfile-"));
  const path = join(dir, "logs", "server.log");
  const f = rotatingFile(path, { maxBytes: 10_000, keep: 3 });
  const line = "x".repeat(99);
  for (let i = 0; i < 1_000; i++) f(`${i} ${line}`);
  f.close();
  const files = readdirSync(join(dir, "logs")).sort();
  check("the log rotates into server.log, .1 and .2 only", JSON.stringify(files) === JSON.stringify(["server.log", "server.log.1", "server.log.2"]), files);
  check("each file stays under the cap", files.every((x) => statSync(join(dir, "logs", x)).size <= 10_000), files.map((x) => statSync(join(dir, "logs", x)).size));
  check("each file is 0600 and the folder 0700", files.every((x) => (statSync(join(dir, "logs", x)).mode & 0o777) === 0o600) && (statSync(join(dir, "logs")).mode & 0o777) === 0o700);
  const last = readFileSync(path, "utf8").trim().split("\n").at(-1) ?? "";
  check("the newest line is in server.log", last.startsWith("999 "), last.slice(0, 20));
  check("the default cap is 5 MB x 3", LOG_FILE.maxBytes === 5 * 1024 * 1024 && LOG_FILE.keep === 3);
  // an existing file with loose permissions is tightened when Searchable opens it
  const g = rotatingFile(join(dir, "loose.log"));
  g("one"); g.close(); chmodSync(join(dir, "loose.log"), 0o644);
  const h = rotatingFile(join(dir, "loose.log")); h("two"); h.close();
  check("an old log file is made 0600 again", (statSync(join(dir, "loose.log")).mode & 0o777) === 0o600);
  rmSync(dir, { recursive: true, force: true });
  void existsSync;
}

// 1. the logger on a fake clock
{
  const out: string[] = [];
  let t = Date.parse("2026-12-03T10:00:00Z");
  const log = makeLogger((l) => out.push(l), () => t);
  for (let i = 0; i < 128; i++) { log("[search] embed failed: One answered 503"); t += 100; }
  log("[search] something else");
  t += 60_000;
  log("[search] embed failed: One answered 503");
  check("each line starts with an ISO timestamp", out.every((l) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z /.test(l)), out);
  check("128 identical errors print once, then one line with the count", out.filter((l) => l.includes("embed failed")).length === 3 && out.some((l) => /embed failed: One answered 503 \(x127 more in the last minute\)/.test(l)), out);
  log.flush();
}
{
  const params = Array.from({ length: 20_000 }, (_, i) => `priya${i}@globex.example`).join(",");
  const line = scrub(`[search] run src_1 failed: Error: Failed query: insert into items (id, title) values ($1, $2)\nparams: ${params},Globex renewal terms\n    at run (engine/run.ts:1:1)`);
  check("a failed query keeps the statement and drops its parameters", line.includes("insert into items") && !line.includes("priya1@globex.example") && !line.includes("Globex renewal terms") && line.length < 2100, line.slice(0, 400));
  check("tokens and secrets are redacted", !/sat_abcdefghijkl|srt_abcdefghijkl|hunter2secret/.test(scrub("Bearer sat_abcdefghijklmnop refresh_token=srt_abcdefghijklmnop client_secret: hunter2secret")));
  check("a long line is capped", scrub("x".repeat(10_000)).length < 2100);
}

// 2. a real server's log after real use
const PORT = Number(process.env.SMOKE_PORT ?? 52381);
const home = mkdtempSync(join(tmpdir(), "search-smoke-log-"));
chmodSync(home, 0o755); // as an older Searchable left it
const lines: string[] = [];
const sink = makeLogger((l) => lines.push(l));
const server = await startServer({ env: { CONNECT: "own", HOME: home, PORT, PG_PORT: Number(process.env.SMOKE_PG_PORT ?? 55455), SECRETS: "file", ENV_DIR: home, UI_URL: undefined, ONE_CLIENT_ID: undefined }, serveUi: false, startScheduler: false, log: sink });
const base = `http://localhost:${PORT}`;
let cookie = "";
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`${base}${path}`, { method, redirect: "manual", headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = res.headers.getSetCookie().find((c) => c.startsWith("search_sid="));
  if (set) cookie = set.split(";")[0]!;
  return { status: res.status, json: await res.json().catch(() => null) as any, headers: res.headers };
};
try {
  const SECRET_QUERY = "zebracorn renewal quartz";
  await call("POST", "/api/v1/sources/sample");
  await call("GET", `/api/v1/search?q=${encodeURIComponent(SECRET_QUERY)}`);
  await call("GET", `/api/v1/search?q=${encodeURIComponent("globex renewal")}`);
  await call("POST", "/api/v1/chat", { message: `${SECRET_QUERY} what changed?` }).catch(() => null);
  // an OAuth sign-in end to end, so a token exists to leak
  const reg = await call("POST", "/register", { client_name: "Log test", redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none", scope: "search:read" });
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const a = await fetch(`${base}/authorize?${new URLSearchParams({ response_type: "code", client_id: reg.json.client_id, redirect_uri: "http://127.0.0.1/cb", code_challenge: challenge, code_challenge_method: "S256", scope: "search:read" })}`, { headers: { cookie }, redirect: "manual" });
  const pending = a.headers.getSetCookie().find((c) => c.startsWith("search_oauth_pending="))!.split(";")[0]!;
  const consent = await fetch(`${base}/oauth/consent`, { method: "POST", redirect: "manual", headers: { cookie: `${cookie}; ${pending}`, "content-type": "application/x-www-form-urlencoded", origin: base }, body: new URLSearchParams({ pending: pending.split("=")[1]!, action: "allow" }) });
  const code = new URL(consent.headers.get("location")!).searchParams.get("code")!;
  const tok = await fetch(`${base}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: reg.json.client_id, code, code_verifier: verifier, redirect_uri: "http://127.0.0.1/cb" }) }).then((r) => r.json()) as any;
  check("the OAuth sign-in worked (so there is a token to leak)", typeof tok.access_token === "string", tok);
  await fetch(`${base}/api/v1/search?q=${encodeURIComponent(SECRET_QUERY)}`, { headers: { authorization: `Bearer ${tok.access_token}` } });
  await fetch(`${base}/api/v1/search?q=x`, { headers: { authorization: "Bearer sat_notarealtokenatall" } });
  // E-53, E-54: the data folder is the person's alone, Postgres only on 127.0.0.1
  check("SEARCHABLE_HOME and its db folder are 0700", (statSync(home).mode & 0o777) === 0o700 && (statSync(server.deps.dbInfo.dataDir ?? join(home, "db")).mode & 0o777) === 0o700, ((statSync(home).mode & 0o777).toString(8)));
  const la = await server.deps.db.execute(sql`show listen_addresses`);
  // PGlite has no listener of its own: Searchable serves it, on 127.0.0.1 (db/pglite.ts)
  check("the database listens on 127.0.0.1 only", server.deps.dbInfo.kind === "pglite" ? /@127\.0\.0\.1:/.test(server.deps.dbInfo.url) : (la.rows[0] as { listen_addresses: string }).listen_addresses === "127.0.0.1", la.rows);
  sink.flush();
  const all = lines.join("\n");
  check("the server logged something, each line timestamped", lines.length > 0 && lines.every((l) => /^\d{4}-\d\d-\d\dT/.test(l)), lines.slice(0, 3));
  check("no access or refresh token in the log", !all.includes(tok.access_token) && !all.includes(tok.refresh_token) && !/sat_[A-Za-z0-9_-]{8}|srt_[A-Za-z0-9_-]{8}/.test(all));
  check("no search query in the log", !all.includes("zebracorn"));
  check("no session id or OAuth code in the log", !all.includes(cookie.split("=")[1]!) && !all.includes(code));
  check("no item text in the log", !all.includes("Globex renewal terms"));
} catch (e) {
  failures++;
  console.log(`FAIL crashed: ${(e as Error).stack}`);
} finally {
  await server.stop();
  rmSync(home, { recursive: true, force: true });
}
// 3. a server started the way pnpm dev and `searchable start` start it (no log option) keeps <home>/logs/server.log
{
  const home3 = mkdtempSync(join(tmpdir(), "search-smoke-logfile-home-"));
  try {
    const s3 = await startServer({ env: { CONNECT: "own", HOME: home3, PORT, PG_PORT: Number(process.env.SMOKE_PG_PORT ?? 55455), SECRETS: "file", ENV_DIR: home3, UI_URL: undefined, ONE_CLIENT_ID: undefined }, serveUi: false, startScheduler: false });
    await fetch(`http://127.0.0.1:${PORT}/api/health`).catch(() => {});
    await s3.stop();
    const file = join(home3, "logs", "server.log");
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    check("pnpm dev and search start keep a log file in the data folder, timestamped, 0600", /^\d{4}-\d\d-\d\dT\S+ \[search\]/m.test(text) && (statSync(file).mode & 0o777) === 0o600, text.slice(0, 200));
  } catch (e) {
    failures++;
    console.log(`FAIL log file server: ${(e as Error).message}`);
  } finally {
    rmSync(home3, { recursive: true, force: true });
  }
}
console.log(failures ? `\n${failures} failed, ${passed} passed` : `\nall ${passed} passed`);
process.exit(failures ? 1 : 0);

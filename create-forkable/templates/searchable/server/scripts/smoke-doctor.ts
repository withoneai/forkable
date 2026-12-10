// `searchable doctor` and GET /api/health?deep=1 (E-29): checks the database, migrations, sign-in,
// sources and the data folder, says what to fix, notices a second Searchable on the same folder.
// A tmp SEARCHABLE_HOME and its own ports; no network.
//
//   SMOKE_PORT=52463 SMOKE_PG_PORT=55606 tsx scripts/smoke-doctor.ts

import "@searchable/core/test-guard";
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { request } from "node:http";
import { ROOT } from "../src/config.js";
import { startServer } from "../src/node.js";

const PORT = Number(process.env.SMOKE_PORT ?? 52377);
const PG = Number(process.env.SMOKE_PG_PORT ?? 55451);
const home = mkdtempSync(join(tmpdir(), "search-smoke-doctor-"));
let failures = 0, passed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail !== undefined ? `  (${JSON.stringify(detail).slice(0, 400)})` : ""}`);
};
const server = await startServer({ env: { CONNECT: "own", HOME: home, PORT, PG_PORT: PG, SECRETS: "file", ENV_DIR: home, UI_URL: undefined, ONE_CLIENT_ID: undefined }, serveUi: false, log: () => {} });
const base = `http://127.0.0.1:${PORT}`;
const get = async (path: string, host = `localhost:${PORT}`) => { const r = await fetch(`${base}${path}`, { headers: { host } }); return { status: r.status, json: await r.json() as any }; };
const run = promisify(execFile);
let decoy: ReturnType<typeof spawn> | null = null;

try {
  let r = await get("/api/health");
  check("plain /api/health stays small", r.status === 200 && r.json.ok === true && !r.json.checks);
  r = await get("/api/health?deep=1");
  const ids = new Set((r.json.checks ?? []).map((c: any) => c.id));
  check("deep health checks Node, the database, migrations, sign-in and the data folder", ["node", "database", "migrations_core", "connect", "disk"].every((i) => ids.has(i)), [...ids]);
  check("a fresh install is healthy (no failed check)", r.status === 200 && r.json.ok === true, r.json.checks?.filter((c: any) => c.status === "fail"));
  check("sign-in not set up says what to run", r.json.checks.find((c: any) => c.id === "connect")?.status === "warn" && /pnpm connect/.test(r.json.checks.find((c: any) => c.id === "connect")?.fix ?? ""));
  // fetch cannot set Host, so a raw request plays a page on another address
  const foreign = await new Promise<number>((ok, bad) => { const q = request({ host: "127.0.0.1", port: PORT, path: "/api/health?deep=1", headers: { host: "search.example.com" } }, (res) => { res.resume(); ok(res.statusCode ?? 0); }); q.on("error", bad); q.end(); });
  check("deep health answers only on this computer", foreign === 403, foreign);

  // the CLI, against this server
  const cli = await run(process.execPath, [join(ROOT, "cli/bin/searchable.mjs"), "doctor", "--json", "--server", base], { env: { ...process.env, SEARCHABLE_HOME: home }, timeout: 60_000 }).catch((e) => e as { stdout: string; code: number });
  const out = JSON.parse((cli as { stdout: string }).stdout);
  check("searchable doctor --json reads the server's checks and exits 0", out.ok === true && out.checks.some((c: any) => c.id === "migrations_core") && !("code" in cli && (cli as { code: number }).code), out.checks?.map((c: any) => c.id));
  const plain = await run(process.execPath, [join(ROOT, "cli/bin/searchable.mjs"), "doctor", "--server", base], { env: { ...process.env, SEARCHABLE_HOME: home, NO_COLOR: "1" }, timeout: 60_000 });
  check("searchable doctor prints plain lines", /Database: (PGlite, )?Postgres \d+/.test(plain.stdout) && /Nothing is broken/.test(plain.stdout), plain.stdout);

  // a second Searchable on the same folder
  decoy = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const real = readFileSync(join(home, "server.json"), "utf8");
  writeFileSync(join(home, "server.json"), JSON.stringify({ url: "http://localhost:1", pid: decoy.pid, at: new Date().toISOString() }));
  r = await get("/api/health?deep=1");
  const second = r.json.checks.find((c: any) => c.id === "second_server");
  check("a second Searchable on the same folder fails the check and says what to do", r.status === 503 && second?.status === "fail" && /SEARCHABLE_HOME/.test(second.fix), second);
  writeFileSync(join(home, "server.json"), real);

  // Searchable not running: the CLI still checks what it can
  const off = await run(process.execPath, [join(ROOT, "cli/bin/searchable.mjs"), "doctor", "--json", "--server", "http://127.0.0.1:1"], { env: { ...process.env, SEARCHABLE_HOME: home }, timeout: 60_000 }).catch((e) => e as { stdout: string });
  const offOut = JSON.parse(off.stdout);
  check("with no server it says Searchable is not running and still checks Node and the folder", offOut.checks.some((c: any) => c.id === "server" && /Not running/.test(c.detail)) && offOut.checks.some((c: any) => c.id === "node"), offOut.checks);
} catch (e) {
  failures++;
  console.log(`FAIL crashed: ${(e as Error).stack}`);
} finally {
  decoy?.kill("SIGKILL");
  await server.stop();
  rmSync(home, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed, ${passed} passed` : `\nall ${passed} passed`);
process.exit(failures ? 1 : 0);

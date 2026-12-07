#!/usr/bin/env node
// Aged-sample check: a forker leaves the Acme sample running for days. This loads the sample
// N days in the past (a test-only clock shift, ./fake-clock.mjs), moves the clock to today, and
// checks the product still answers the same way, first in the same process, then after a
// restart and a full update of every source.
//
//   node scripts/aged/run.mjs                 ages 1, 7 and 40 days
//   AGES=7 node scripts/aged/run.mjs          one age
//   AGED_UI=1 node scripts/aged/run.mjs       also starts the UI and runs smoke-consol on each aged sample
//   AGED_UI=consol,launch,time ...            the UI smokes to run (ui/scripts/smoke-<name>.mjs)
//
// Own ports and homes (never the owner's 52289/55441/~/.search): API 52397, Postgres 55511,
// UI 5787, homes under /tmp/search-aged-check. Exits 0 when every check passes.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { watchRealHome } from "../../packages/core/src/real-home-guard.mjs";
// fails the run loudly if it touched the real ~/.search; sets SEARCHABLE_SMOKE=1 for every child
watchRealHome("run.mjs");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = Number(process.env.AGED_PORT ?? 52397), PG = Number(process.env.AGED_PG_PORT ?? 55511), UI = Number(process.env.AGED_UI_PORT ?? 5787);
const BASE = `http://127.0.0.1:${PORT}`;
const AGES = (process.env.AGES ?? "1,7,40").split(",").map(Number);
const TMP = process.env.AGED_HOME ?? "/tmp/search-aged-check";
const DAY = 86_400_000;
let failed = 0, passed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (cond, name, detail = "") => { if (cond) { passed++; console.log(`  ok  ${name}`); } else { failed++; console.log(`  FAIL ${name}${detail ? `: ${detail}` : ""}`); } };

function startServer(home, clockFile) {
  const env = {
    ...process.env, NODE_ENV: "development", SEARCHABLE_HOME: home, SEARCHABLE_PORT: String(PORT), SEARCHABLE_PG_PORT: String(PG),
    SEARCHABLE_UI_URL: `http://localhost:${UI}`, SEARCHABLE_AGENT_HOME: resolve(home, "agents"), SEARCHABLE_FAKE_CLOCK_FILE: clockFile,
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import ${resolve(ROOT, "scripts/aged/fake-clock.mjs")}`.trim(),
  };
  const p = spawn("npx", ["tsx", "src/node.ts"], { cwd: resolve(ROOT, "server"), env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let log = ""; p.stdout.on("data", (d) => { log += d; }); p.stderr.on("data", (d) => { log += d; });
  p.logText = () => log;
  return p;
}
async function stop(p) {
  if (!p || p.exitCode !== null) return;
  try { process.kill(-p.pid, "SIGTERM"); } catch { /* gone */ }
  for (let i = 0; i < 100 && p.exitCode === null; i++) await sleep(100);
  if (p.exitCode === null) try { process.kill(-p.pid, "SIGKILL"); } catch { /* gone */ }
  for (let i = 0; i < 50; i++) { try { await fetch(`${BASE}/api/health`); await sleep(100); } catch { break; } }
}
async function up(p) {
  for (let i = 0; i < 300; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) return; } catch { /* starting */ }
    if (p.exitCode !== null) throw new Error(`server exited: ${p.logText().slice(-800)}`);
    await sleep(200);
  }
  throw new Error("server did not start");
}
let cookie = "";
async function api(path, init = {}) {
  const r = await fetch(BASE + path, { ...init, headers: { "content-type": "application/json", cookie, ...(init.headers ?? {}) } });
  const set = r.headers.get("set-cookie"); if (set) cookie = set.split(";")[0];
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${path} ${r.status} ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}
const search = (q, tz = "Asia/Qatar") => api(`/api/v1/search?q=${encodeURIComponent(q)}&tz=${tz}`);
async function updateAll() {
  const t0 = new Date().toISOString();
  const { sources } = await api("/api/v1/sources");
  for (const s of sources) await api(`/api/v1/sources/${s.id}/sync`, { method: "POST", body: "{}" });
  for (let i = 0; i < 300; i++) {
    const { sources: now } = await api("/api/v1/sources");
    if (now.every((s) => (s.health?.lastAttemptAt ?? "") > t0 && s.health?.status !== "running" && !s.health?.running)) return now;
    await sleep(300);
  }
  throw new Error("sources did not finish updating");
}

/** What must hold however old the sample is. `label` names the state being checked. */
async function checks(label, clockMs) {
  const contract = await search("contract review");
  const folded = contract.results.filter((r) => /contract review/i.test(r.title ?? "") && (r.members?.length ?? 0) >= 2);
  ok(folded.length === 1, `${label}: a meeting and its notes are one row`, contract.results.slice(0, 4).map((r) => `${r.kind} ${r.title} ${r.occurredAt} m${r.members?.length ?? 0}`).join(" | "));
  const lunch = await search("lunch owen");
  ok(lunch.results.filter((r) => r.title === "Lunch w/ Owen").length === 1, `${label}: the invite on two calendars is one row`);
  const changes = await api(`/api/v1/changes?since=${encodeURIComponent(new Date(clockMs - 60_000).toISOString())}&limit=500`);
  const moved = (changes.changes ?? []).filter((c) => c.change === "changed" && (c.fields ?? []).some((f) => /occurred|start|end|due|date/i.test(f.field)));
  ok(moved.length === 0, `${label}: updating an aged sample records no false date changes`, moved.slice(0, 3).map((c) => c.summary).join(" | "));
  // Coming up is what starts after now, by the server's clock, and nothing that already started
  const upcoming = await search("is:upcoming");
  const past = upcoming.results.filter((r) => Date.parse(r.when?.at ?? r.occurredAt) < clockMs - 60_000 && !(r.when?.end && Date.parse(r.when.end) > clockMs));
  ok(past.length === 0, `${label}: Coming up holds nothing that already happened`, past.map((r) => `${r.title} ${r.occurredAt}`).join(" | "));
  const asOf = Date.parse(contract.asOf ?? "");
  ok(Math.abs(asOf - clockMs) < 5 * 60_000, `${label}: asOf is today, not the day the sample was loaded`, contract.asOf);
  for (const tz of ["Asia/Qatar", "America/Los_Angeles"]) {
    const latest = await search("latest from Initech", tz);
    const first = latest.results[0];
    ok(first && Date.parse(first.occurredAt) <= clockMs, `${label}: latest from Initech is something that already happened (${tz})`, first ? `${first.title} ${first.occurredAt}` : "no rows");
  }
}

/** The sample is on today's calendar: something is still coming up, and the newest mail is days old at most. */
async function current(label, age, clockMs = Date.now()) {
  const up = await search("is:upcoming");
  ok(up.results.length >= 3, `${label}: Coming up has meetings again after ${age} day${age === 1 ? "" : "s"}`, `${up.results.length} upcoming`);
  const mail = await search("type:mail", "America/Los_Angeles");
  const newest = Math.max(...mail.results.map((r) => Date.parse(r.occurredAt)));
  ok(clockMs - newest < 3 * DAY && newest <= clockMs + 60_000, `${label}: the newest mail is from the last few days`, new Date(newest).toISOString());
}
/** The check at start runs in the background; wait for its line in the server log. */
async function waitCurrent() {
  for (let i = 0; i < 600 && !/the Acme sample moved/.test(server.logText()); i++) await sleep(200);
}

async function uiSmokes(label) {
  const names = process.env.AGED_UI === "1" ? ["consol"] : process.env.AGED_UI.split(",");
  const ui = spawn("npx", ["vite", "--port", String(UI), "--strictPort"], { cwd: resolve(ROOT, "ui"), env: { ...process.env, SEARCHABLE_PORT: String(PORT), SEARCHABLE_UI_PORT: String(UI) }, stdio: "ignore", detached: true });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://localhost:${UI}/`)).ok) break; } catch { /* starting */ } await sleep(200); }
    for (const n of names) {
      const r = await new Promise((res) => { const s = spawn("node", [`scripts/smoke-${n}.mjs`], { cwd: resolve(ROOT, "ui"), env: { ...process.env, SMOKE_URL: `http://localhost:${UI}` }, stdio: "inherit" }); s.on("exit", res); });
      ok(r === 0, `${label}: ui smoke-${n} passes`);
    }
  } finally { try { process.kill(-ui.pid, "SIGTERM"); } catch { /* gone */ } }
}

let server = null;
const cleanup = async () => { await stop(server); };
process.on("SIGINT", async () => { await cleanup(); process.exit(130); });
try {
  for (const age of AGES) {
    console.log(`sample loaded ${age} day${age === 1 ? "" : "s"} ago`);
    const home = resolve(TMP, `age-${age}`); rmSync(home, { recursive: true, force: true }); mkdirSync(home, { recursive: true });
    const clock = resolve(home, "clock"); writeFileSync(clock, String(-age * DAY));
    cookie = "";
    server = startServer(resolve(home, "home"), clock); await up(server);
    await api("/api/v1/sources/sample", { method: "POST", body: "{}" });
    await checks("fresh", Date.now() - age * DAY);
    // the days pass with the same process running
    writeFileSync(clock, "0"); await sleep(300);
    await checks("still running", Date.now());
    await updateAll();
    await checks("still running, after an update", Date.now());

    // a restart days later (a laptop that slept, a watch reload, pnpm dev again)
    await stop(server); server = startServer(resolve(home, "home"), clock); await up(server);
    // a restart moves it too (the check at start)
    await waitCurrent();
    await checks("restarted", Date.now());
    await current("restarted", age);
    await updateAll();
    await checks("restarted, after an update", Date.now());
    if (process.env.AGED_UI) await uiSmokes(`${age}d`);
    // one more day with the same process running; the person opens the sample again and it moves to
    // today, everything at once (server/src/sample.ts). The engine's clock runs a day ahead of the
    // database's here, which is why core reads "now" from the engine, never Postgres' now().
    writeFileSync(clock, String(DAY)); await sleep(300);
    await api("/api/v1/sources/sample", { method: "POST", body: "{}" });
    await checks("a day later, sample reopened", Date.now() + DAY);
    await current("a day later, sample reopened", 1, Date.now() + DAY);
    await stop(server); server = null;
  }
} catch (e) { failed++; console.log(`  FAIL ${e.message}`); if (server) console.log(server.logText().slice(-1500)); }
finally { await cleanup(); }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

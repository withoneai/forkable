// Scheduler smoke: every run waits for one of SYNC_CONCURRENCY slots (kicks
// included, not just the tick), and a restart closes runs a previous process left
// "running" and queues their sources again. On the Acme sample, tmp home, own ports.
//
//   pnpm --filter @searchable/server smoke:scheduler

// Must stay the first import: fails the run if it touches the repo's Connect ask or .env.
import "@searchable/core/test-guard";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import pg from "pg";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { bootDatabase, dbSchema, engineOf, pgliteLockFile, runSource, tryLease } from "@searchable/core";
import { installCrashGuard, startServer } from "../src/node.js";

const { runs, sources } = dbSchema;
const PORT = Number(process.env.SMOKE_PORT ?? 52378);
const PG_PORT = Number(process.env.SMOKE_PG_PORT ?? 55458);
const home = mkdtempSync(join(tmpdir(), "search-smoke-sched-"));
let failures = 0, passed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail !== undefined ? `  (${JSON.stringify(detail).slice(0, 300)})` : ""}`);
};
const env = { CONNECT: "own" as const, HOME: home, PORT, PG_PORT, SECRETS: "file" as const, ENV_DIR: home, UI_URL: undefined, ONE_CLIENT_ID: undefined, SYNC_CONCURRENCY: 2 };

let server = await startServer({ env, serveUi: false, startScheduler: false, log: () => {} });
try {
  const res = await fetch(`${server.url}/api/v1/sources/sample`, { method: "POST", headers: { host: `localhost:${PORT}` } });
  check("the Acme sample signs in and indexes", res.status === 200);
  const ids = (await server.deps.db.select({ id: sources.id }).from(sources)).map((r) => r.id);

  // 1. kicks share the slots: count runs in progress while every source is kicked at once
  let peak = 0;
  const watch = setInterval(() => {
    void server.deps.db.select({ n: sql<number>`count(*)::int` }).from(runs).where(eq(runs.outcome, "running"))
      .then(([r]) => { peak = Math.max(peak, r?.n ?? 0); }).catch(() => {});
  }, 5);
  const kicked = ids.map((id) => server.deps.scheduler.kick(id, { trigger: "manual" }));
  // while two run, the rest are in line: they say waiting, never updating with nothing done
  await new Promise((r) => setTimeout(r, 30));
  const marks = ids.map((id) => server.deps.scheduler.progress(id)).filter(Boolean);
  check("sources in line for a slot report waiting", ids.length <= 2 || marks.some((p) => p!.waiting), marks);
  check("at most 2 are not waiting", marks.filter((p) => !p!.waiting).length <= 2, marks);
  await Promise.all(kicked);
  clearInterval(watch);
  check(`${ids.length} kicks never ran more than 2 at once (peak ${peak})`, peak > 0 && peak <= 2, peak);
  const left = await server.deps.db.select({ n: sql<number>`count(*)::int` }).from(runs).where(eq(runs.outcome, "running"));
  check("every kicked run finished", left[0]?.n === 0, left);

  // 2. live progress: a multi-page run writes its counters to its runs row before it ends
  const seen: { live: { fetched: number; rowFetched: number; itemCount?: number } | null } = { live: null };
  for (const id of ids) {
    await runSource(server.deps.ctx, id, {
      trigger: "manual", full: true,
      onProgress: (p) => {
        if (seen.live) return;
        void server.deps.db.select({ fetched: runs.fetched, outcome: runs.outcome }).from(runs).where(eq(runs.id, p.runId))
          .then(([r]) => { if (!seen.live && r?.outcome === "running") seen.live = { fetched: p.fetched, rowFetched: r.fetched, itemCount: p.itemCount }; });
      },
    });
    await new Promise((r) => setTimeout(r, 50));
    if (seen.live) break;
  }
  const live = seen.live as { fetched: number; rowFetched: number } | null;
  check("a run in progress shows its counters in its runs row", !!live && live.fetched > 0 && live.rowFetched > 0, live);

  // 3. a run a crashed process left behind
  const victim = ids[0]!;
  const old = new Date(Date.now() - 60_000);
  await server.deps.db.insert(runs).values({ id: "run_stale_smoke", sourceId: victim, trigger: "schedule", startedAt: old, outcome: "running" });
  await server.deps.db.update(sources).set({ status: "syncing", lastAttemptAt: old }).where(eq(sources.id, victim));
  await server.stop();

  server = await startServer({ env, serveUi: false, startScheduler: true, log: () => {} });
  let stale: { outcome: string; finishedAt: Date | null } | undefined;
  for (let i = 0; i < 50; i++) {
    [stale] = await server.deps.db.select({ outcome: runs.outcome, finishedAt: runs.finishedAt }).from(runs).where(eq(runs.id, "run_stale_smoke"));
    if (stale?.outcome !== "running") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  check("a restart closes the left-over run as cancelled", stale?.outcome === "cancelled" && !!stale.finishedAt, stale);
  // recoverInterrupted closes the run first and requeues the source a moment later: wait for both
  let src: { status: string; nextRunAt: Date | null } | undefined;
  for (let i = 0; i < 50; i++) {
    [src] = await server.deps.db.select({ status: sources.status, nextRunAt: sources.nextRunAt }).from(sources).where(eq(sources.id, victim));
    if (src?.status !== "syncing") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  check("and puts its source back in the queue", src?.status !== "syncing" && !!src?.nextRunAt && src.nextRunAt.getTime() <= Date.now() + 1000, src);

  // 4. E-45: a second server on the same data leaves the runs a live process owns alone,
  //    and E-46: its clean stop leaves the shared Postgres running for the first
  const busy = ids[1]!;
  await server.deps.db.insert(runs).values({ id: "run_live_smoke", sourceId: busy, trigger: "schedule", startedAt: old, outcome: "running" });
  await server.deps.db.update(sources).set({ status: "syncing", lastAttemptAt: old }).where(eq(sources.id, busy));
  // SEARCHABLE_DB=pglite runs this smoke on PGlite (docs/PGLITE.md). There the lease is a lock in this process,
  // and a second server in this process shares the one open PGlite.
  const lite = engineOf(server.deps.db) === "pglite";
  const owner = lite ? null : new pg.Client({ connectionString: `postgres://search:search@127.0.0.1:${server.deps.dbInfo.port}/search` });
  await owner?.connect();
  await owner?.query("select pg_advisory_lock(hashtext($1))", [busy]);
  const held = lite ? await tryLease(server.deps.db, busy) : null;
  if (lite) check("the lease of a source nobody runs can be taken", !!held);
  // a run of a source whose lease is held never starts, on either engine
  const refused = await runSource(server.deps.ctx, busy, { trigger: "manual" });
  check("a run of a source that already runs is refused, not started twice", refused.outcome === "cancelled" && refused.error?.code === "conflict", refused);
  const second = await startServer({ env: { ...env, PORT: PORT + 1 }, serveUi: false, startScheduler: true, log: () => {} });
  await new Promise((r) => setTimeout(r, 1500));
  const [liveRun] = await server.deps.db.select({ outcome: runs.outcome }).from(runs).where(eq(runs.id, "run_live_smoke"));
  const [liveSrc] = await server.deps.db.select({ status: sources.status }).from(sources).where(eq(sources.id, busy));
  check("a second server leaves a run another live process holds alone (E-45)", liveRun?.outcome === "running" && liveSrc?.status === "syncing", { liveRun, liveSrc });
  await second.stop();
  const alive = await server.deps.db.execute(sql`select 1 as one`).then(() => true, () => false);
  check("the second server's clean stop leaves Postgres running for the first (E-46)", alive);
  await owner?.query("select pg_advisory_unlock_all()");
  await owner?.end();
  await held?.release();
  if (lite) {
    // every source at once, each twice: the second of a pair is refused or waits its turn, nothing hangs
    const both = await Promise.race([
      Promise.all(ids.flatMap((id) => [runSource(server.deps.ctx, id, { trigger: "manual" }), runSource(server.deps.ctx, id, { trigger: "manual" })])),
      new Promise<null>((r) => setTimeout(() => r(null), 120_000)),
    ]);
    check("two runs of every source at once all end (no deadlock)", !!both, "timed out after 120 s");
    const pairs = both ? ids.map((_, i) => [both[i * 2]!.outcome, both[i * 2 + 1]!.outcome]) : [];
    check("and in each pair at most one ran", pairs.length > 0 && pairs.every((p) => p.filter((o) => o !== "cancelled").length <= 1), pairs);
    const after = await runSource(server.deps.ctx, busy, { trigger: "manual" });
    check("a released lease can be taken again", after.error?.code !== "conflict", after);
  }
  await server.deps.db.update(runs).set({ outcome: "cancelled", finishedAt: new Date() }).where(eq(runs.id, "run_live_smoke"));
  await server.deps.db.update(sources).set({ status: "healthy" }).where(eq(sources.id, busy));
  await server.stop();

  if (lite) {
    // 5 on PGlite: one process per folder. A second process is refused in plain words while this one has it
    // open, and a lock file a dead process left is replaced.
    const dir = server.deps.dbInfo.dataDir!;
    server = await startServer({ env, serveUi: false, startScheduler: false, log: () => {} });
    const probe = `import { bootDatabase } from "@searchable/core"; try { const b = await bootDatabase({ home: ${JSON.stringify(home)}, engine: "pglite" }); await b.stop(); console.log("OPENED"); } catch (e) { console.log("REFUSED " + e.message); }`;
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", probe], { encoding: "utf8", cwd: import.meta.dirname, env: { ...process.env, SEARCHABLE_SMOKE: "1" } });
    check("a second process on the open PGlite folder is refused, with this process named", child.stdout.includes(`REFUSED Another Searchable (process ${process.pid})`), `${child.stdout} ${child.stderr}`.slice(0, 400));
    const alive = await server.deps.db.execute(sql`select 1 as one`).then(() => true, () => false);
    check("and the first keeps working", alive);
    await server.stop();
    check("a clean stop removes the lock file", !existsSync(pgliteLockFile(dir)));
    writeFileSync(pgliteLockFile(dir), JSON.stringify({ pid: 2 ** 22 - 3, started: "long ago", port: 1, at: "2020-01-01T00:00:00Z" }));
    server = await startServer({ env, serveUi: false, startScheduler: false, log: () => {} });
    const n = await server.deps.db.select({ n: sql<number>`count(*)::int` }).from(sources);
    check("a lock file a dead process left is replaced, and the data is still there", (n[0]?.n ?? 0) === ids.length, n);
  } else {
  // 5. E-46: a Postgres a crashed server left running is adopted and stopped on a clean exit
  const orphan = await bootDatabase({ home, pgPort: PG_PORT, log: () => {} });
  await orphan.db.$client.end();
  // the crashed process: its connections die with it, its Postgres keeps running and nobody stops it
  const killer = new pg.Client({ connectionString: `postgres://search:search@127.0.0.1:${orphan.port}/postgres` });
  await killer.connect();
  await killer.query("select pg_terminate_backend(pid) from pg_stat_activity where pid <> pg_backend_pid() and backend_type = 'client backend'");
  await killer.end();
  const pidFile = join(home, "db", "postmaster.pid");
  const orphanPid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8").split("\n")[0]) : 0;
  server = await startServer({ env, serveUi: false, startScheduler: false, log: () => {} });
  check("a restart reuses the Postgres left running", server.deps.dbInfo.port === orphan.port && orphanPid > 0, { port: server.deps.dbInfo.port, orphanPid });
  await server.stop();
  let gone = false;
  for (let i = 0; i < 50 && !gone; i++) { try { process.kill(orphanPid, 0); await new Promise((r) => setTimeout(r, 100)); } catch { gone = true; } }
  check("and its clean stop stops that Postgres too (E-46)", gone && !existsSync(pidFile));
  server = await startServer({ env, serveUi: false, startScheduler: false, log: () => {} });
  }

  // 6. E-50: a stray rejection is logged and Searchable keeps going; an uncaught error stops cleanly, then exits 1
  const lines: string[] = [];
  let stopped = 0, exitCode: number | null = null;
  const off = installCrashGuard({ log: (l) => lines.push(l), stop: async () => { stopped++; }, exit: (c) => { exitCode = c; } });
  const emit = process.emit.bind(process) as unknown as (event: string, ...args: unknown[]) => boolean;
  emit("unhandledRejection", new Error("background boom"), Promise.resolve());
  check("an unhandled rejection is logged, not fatal (E-50)", lines.some((l) => l.includes("background boom")) && exitCode === null && stopped === 0, lines);
  emit("uncaughtException", new Error("sync boom"), "uncaughtException");
  await new Promise((r) => setTimeout(r, 50));
  check("an uncaught error stops Searchable first, then exits 1 (E-50)", stopped === 1 && exitCode === 1, { stopped, exitCode });
  off();
} catch (e) {
  failures++;
  console.log(`FAIL crashed: ${(e as Error).stack}`);
} finally {
  await server.stop();
  rmSync(home, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} failed, ${passed} passed` : `\nall ${passed} passed`);
process.exit(failures ? 1 : 0);

// The local entry (SPEC 13): load env, refuse a busy pinned port, boot the
// database (embedded Postgres with pgvector, or SEARCHABLE_DATABASE_URL), the Connect
// store, built-in profiles, deps, Hono on 127.0.0.1, the scheduler. In `pnpm dev`
// (SEARCHABLE_UI_URL set) every non-API path 302s to Vite; otherwise ui/dist is
// served with an SPA fallback.

import { logToFile, scrub, serverLog } from "./log.js";
import { hashStoredSessions } from "./session.js";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import {
  analyzeStale, remapSource, sourcesBehind, bootDatabase, ensurePrivateDir, fixtureTransport, getSettings, loadBuiltinPacks, loadSampleWorld, maskDatabaseUrl, upsertBuiltins,
  type EngineCtx, type FixtureTransport, type SampleWorld,
} from "@searchable/core";
import { createApp } from "./app.js";
import { stopPendingLogins } from "./agents.js";
import { applyStoredConnect, connectConfigured, connectModeOf, connectPinned, DEFAULT_PORT, homeMoveNote, loadEnv, connectEnvOf, ROOT, type ServerEnv } from "./config.js";
import { createConnect, onConnected } from "./connect.js";
import { dropAbandonedStages } from "./default-connect.js";
import { applyPodConnect, ensurePodOwner, isPod, POD_OWNER_ID, readPodConfig } from "./pod.js";
import { ConnectCreator } from "./connect-create.js";
import { ConnectStore } from "./connect-store.js";
import type { Deps } from "./deps.js";
import { createHub } from "./events.js";
import { createScheduler } from "./scheduler.js";
import { keepSampleCurrent, readSampleAnchor } from "./sample.js";
import { askHash } from "./routes/setup.js";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

export const VERSION: string = (() => {
  try { return (JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as { version?: string }).version ?? "0.0.0"; } catch { return "0.0.0"; }
})();

/** The start line's sign-in part, in plain words. */
function signInLine(deps: Deps): string {
  const mode = connectModeOf(deps.env);
  if (mode === "pod") return "pod owner (One Connect)";
  if (mode === "off") return "off (SEARCHABLE_CONNECT=off), the Acme sample only";
  if (mode === "own") return connectConfigured(deps.env) ? `your own Connect app (${deps.connectSetup?.resolution.source === "store" ? "setup screen" : ".env + store"})` : "your own Connect app, not finished: open /setup/connect";
  if (!deps.oneConnect) return "off: connect-broker/public.json is missing, open /setup/connect";
  // the default app has one callback registered, on the pinned port
  const why = deps.env.CONNECT === "default" ? "pinned by SEARCHABLE_CONNECT=default; your own app's values are not read" : "default, no own app set up";
  return deps.env.PORT === DEFAULT_PORT ? `Searchable's Connect app (${why})` : `Searchable's Connect app (${why}), but it returns to port ${DEFAULT_PORT} only, so a real sign-in on ${deps.env.PORT} will not finish`;
}

export interface StartedServer { url: string; port: number; env: ServerEnv; deps: Deps; stop(): Promise<void> }

function portFree(port: number, host: string): Promise<boolean> {
  return new Promise((done) => {
    const srv = net.createServer();
    srv.once("error", () => done(false));
    srv.listen(port, host, () => srv.close(() => done(true)));
  });
}

const PLACEHOLDER = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Searchable</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="icon" type="image/png" sizes="32x32" href="/icon-32.png">
<style>body{font:14px/1.5 Inter,system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem}code{background:#f3f3f3;padding:.1rem .3rem;border-radius:3px}</style></head>
<body><h1>Searchable</h1><p>The server is up. The UI is not built yet.</p>
<p>Run <code>pnpm dev</code> for the dev UI on port 5680, or <code>pnpm build</code> and reload this page.</p>
<p>API: <a href="/api/health">/api/health</a></p></body></html>`;

export interface StartOptions { env?: Partial<ServerEnv>; log?: (line: string) => void; startScheduler?: boolean; serveUi?: boolean }

export async function startServer(options: StartOptions = {}): Promise<StartedServer> {
  const log = options.log ?? serverLog;
  const env = loadEnv(options.env);
  if (homeMoveNote) log(`[searchable] ${homeMoveNote}`);
  // the process logger also keeps <home>/logs/server.log, 5 MB x 3, 0600 (E-41); SEARCHABLE_LOG_FILE=0 turns it off
  if (!options.log && process.env.SEARCHABLE_LOG_FILE !== "0") log(`[search] log file: ${logToFile(env.HOME)}`);
  const host = "127.0.0.1";
  if (!(await portFree(env.PORT, host))) {
    throw Object.assign(new Error(`port ${env.PORT} is in use. Searchable pins it because the One Connect redirect http://localhost:${env.PORT}/api/one/callback is registered once. Stop the other process.`), { code: "EADDRINUSE" });
  }

  const database = await bootDatabase({ home: env.HOME, pgPort: env.PG_PORT, databaseUrl: env.DATABASE_URL ?? null, engine: env.DB, pgliteDir: env.PGLITE_DIR, forceKeyword: env.FORCE_KEYWORD, log: (l) => log(`[search] ${l}`) });
  // planner statistics missing or behind (an unclean stop loses them): analyze in the background (perf item 4)
  void analyzeStale(database.db, (l) => log(`[search] ${l}`));
  const packs = loadBuiltinPacks(join(env.ROOT, "profiles"));
  const up = await upsertBuiltins(database.db, packs);
  // E-55: sessions an older Searchable stored in the clear are hashed (they keep working)
  const hashed = await hashStoredSessions(database.db);
  if (hashed) log(`[search] ${hashed} browser session${hashed === 1 ? "" : "s"} now stored as a hash`);
  if (up.created || up.updated) log(`[search] built-in profiles: ${up.created} new, ${up.updated} updated`);
  if (up.moved.length) log(`[search] ${up.moved.length} source${up.moved.length === 1 ? "" : "s"} moved to the newer built-in setup; re-reading from stored records, no calls to the tools`);

  const store = new ConnectStore(env.HOME, env.SECRETS);
  const hub = createHub();
  // The sample's dates are written relative to one moment, its anchor. The anchor is the moment
  // the sample was first indexed, kept beside the data, so a restart days later reads the same
  // world the index holds. Before this, every start re-resolved the dates to "now": sources that
  // re-read everything moved a day while delta sources kept the old dates, and a meeting fell
  // apart from its notes (scripts/aged).
  const anchorFile = resolve(env.HOME, "sample-anchor.json");
  const sampleAnchor = await readSampleAnchor(database.db, anchorFile);
  let anchor: Date = sampleAnchor ?? new Date();
  let sample: { world: SampleWorld; transport: FixtureTransport } | null = null;
  const loadSample = () => {
    if (!sample) {
      const world = loadSampleWorld(join(env.ROOT, "fixtures", "sample"), anchor);
      sample = { world, transport: fixtureTransport(world) };
    }
    return sample;
  };
  /** A fresh sample index starts a new anchor (now), and the world is read again from it. */
  const anchorSample = (at: Date) => {
    anchor = at; sample = null;
    ensurePrivateDir(env.HOME);
    writeFileSync(anchorFile, `${JSON.stringify({ at: at.toISOString() })}\n`, { mode: 0o600 });
  };
  const deps = {
    db: database.db, env, capability: database.capability, oneConnect: null, hub, connectSetup: null, version: VERSION,
    dbInfo: { kind: database.kind, url: maskDatabaseUrl(database.url), dataDir: database.dataDir, port: database.port, version: database.serverVersion },
    sample: loadSample, anchorSample, sampleAnchor: () => anchor, log,
  } as unknown as Deps;
  const ctx: EngineCtx = {
    db: database.db,
    get oneConnect() { return deps.oneConnect; },
    capability: database.capability,
    settingsFor: (userId) => getSettings(database.db, userId),
    get transport() { return loadSample().transport; },
    get world() { return loadSample().world; },
    emit: (userId, ev) => hub.emit(userId, ev),
    log: (l) => log(`[search] ${l}`),
    now: () => new Date(),
  };
  deps.ctx = ctx;

  // A pod: the Connect app and its one owner come from the pod secret, never from .env or the setup store.
  const pod = isPod() ? readPodConfig() : null;
  if (pod) {
    applyPodConnect(env, pod);
    deps.oneConnect = createConnect(env, database.db, { log });
    await ensurePodOwner(deps, pod);
  }
  // Connect: .env ids (pnpm connect) and the setup store (Keychain first), reloadable.
  const resolution = pod ? { values: {}, source: "store" as const, shadowedClientId: null } : await applyStoredConnect(env, store);
  if (!pod) deps.oneConnect = createConnect(env, database.db, { log });
  const creator = new ConnectCreator({
    root: env.ROOT, log,
    onApproved: async () => {
      ensurePrivateDir(env.HOME);
      writeFileSync(resolve(env.HOME, "connect-ask.json"), `${JSON.stringify({ hash: askHash(env), at: new Date().toISOString() })}\n`, { mode: 0o600 });
      await deps.connectSetup!.reload();
    },
  });
  deps.connectSetup = {
    // public ids only, and nothing at all while the app is pinned (audit 2 Low)
    store, resolution, envSnapshot: connectPinned(env) ? "" : JSON.stringify(connectEnvOf(env)), creator,
    async reload() {
      if (pod) return;
      const fromEnv = connectPinned(env) ? {} : connectEnvOf(env);
      this.resolution = await applyStoredConnect(env, store, fromEnv);
      this.envSnapshot = JSON.stringify(fromEnv);
      deps.oneConnect = createConnect(env, database.db, { log });
    },
  };
  deps.scheduler = createScheduler(deps);
  // audit 2: one account per One user is enforced by a unique index; an older database with duplicates keeps
  // starting without it, and says so once
  void database.db.$client.query("select 1 from pg_indexes where indexname = 'users_one_user_id_uq'").then((r) => {
    if (!r.rowCount) log("[search] two accounts share a One user id, so the one-account-per-person index is not on; sign-ins still pick the first");
  }).catch(() => {});
  // sign-ins a previous process left staged (between the code exchange and promotion) never run (audit 2 H2)
  void dropAbandonedStages(database.db).catch(() => {});

  const app = createApp(deps);
  const isApi = (p: string) => p.startsWith("/api/") || p === "/api" || p.startsWith("/mcp") || p.startsWith("/.well-known/") || p.startsWith("/oauth/") || ["/authorize", "/token", "/register", "/revoke", "/start.md", "/skill.md", "/llms.txt"].includes(p);
  if (env.UI_URL) {
    app.get("*", (c) => {
      if (isApi(c.req.path)) return c.json({ error: { code: "not_found", message: "No such route." } }, 404);
      const u = new URL(c.req.url);
      return c.redirect(`${env.UI_URL}${u.pathname}${u.search}`, 302);
    });
  } else if (options.serveUi !== false) {
    // checked on every request (E-49): `pnpm build` while Searchable runs, then a reload, shows the app
    const dist = resolve(env.ROOT, "ui", "dist");
    const index = resolve(dist, "index.html");
    app.use("/*", serveStatic({ root: relative(process.cwd(), dist) || "." }));
    app.get("*", (c) => {
      if (isApi(c.req.path)) return c.json({ error: { code: "not_found", message: "No such route." } }, 404);
      if (!existsSync(index)) return c.html(PLACEHOLDER);
      return c.html(readFileSync(index, "utf8"));
    });
  } else {
    app.get("/", (c) => c.html(PLACEHOLDER));
  }

  const server: ServerType = await new Promise((ok) => {
    const s = serve({ fetch: app.fetch, port: env.PORT, hostname: host }, () => ok(s));
  });
  // every source whose stored reading is behind its setup re-maps now from what Searchable stored, no calls to
  // the tools: the ones just moved to a newer built-in (profile/upgrade.ts) and any a stopped start left
  // half done. The scheduler leaves them alone until that is done; the next start picks up what is left.
  const behind = options.startScheduler !== false ? [...new Set([...up.moved, ...(await sourcesBehind(database.db))])] : [];
  if (behind.length) log(`[search] ${behind.length} source${behind.length === 1 ? "" : "s"} to re-read from stored records`);
  if (options.startScheduler !== false && behind.length) {
    const release = deps.scheduler.hold(behind);
    void (async () => {
      try {
        for (const id of behind) {
          const r = await remapSource(ctx, id).catch((e) => { log(`[search] re-reading ${id} with the newer setup failed: ${e instanceof Error ? e.message : String(e)}`); return null; });
          if (r) log(`[search] ${id}: ${r.remapped} records re-read with the newer built-in setup`);
        }
      } finally { release(); }
    })();
  }
  if (options.startScheduler !== false) deps.scheduler.start();
  // the Acme sample stays on today's calendar while Searchable runs for days (sample.ts); checked at
  // start and every 10 minutes, a no-op until the sample's day has passed
  const keepCurrent = () => { void keepSampleCurrent(deps).catch((e) => log(`[search] could not move the Acme sample to today: ${e instanceof Error ? e.message : String(e)}`)); };
  const sampleTimer = options.startScheduler !== false ? setInterval(keepCurrent, 10 * 60_000) : null;
  sampleTimer?.unref();
  if (sampleTimer) keepCurrent();
  // The owner's profile, sources and first runs, off the boot path (the same work a Sign in with One callback does).
  if (pod) {
    onConnected(deps, POD_OWNER_ID)
      .then((r) => log(`[search] pod owner ready: ${r.sourceIds.length} sources`))
      .catch((err: unknown) => log(`[search] pod owner setup failed: ${err instanceof Error ? err.message : String(err)}`));
  }

  const url = `http://localhost:${env.PORT}`;
  // Where this Searchable answers, for the CLI on the same SEARCHABLE_HOME (`searchable install` and friends).
  const runtimeFile = resolve(env.HOME, "server.json");
  try { writeFileSync(runtimeFile, `${JSON.stringify({ url, pid: process.pid, at: new Date().toISOString() })}\n`, { mode: 0o600 }); } catch { /* a hint only */ }
  const db = database.kind === "pglite" ? `PGlite (Postgres ${database.serverVersion}) in ${database.dataDir ?? "memory"}` : database.kind === "embedded" ? `embedded Postgres ${database.serverVersion} on ${database.port}` : `external ${maskDatabaseUrl(database.url)}`;
  const cap = database.capability.mode === "hybrid" ? `hybrid (pgvector ${database.capability.pgvector})` : `keyword-only (${database.capability.reason})`;
  log(`Searchable · ${url} · ${db} · ${cap} · sign in: ${signInLine(deps)}`);

  let stopping = false;
  return {
    url, port: env.PORT, env, deps,
    async stop() {
      if (stopping) return;
      stopping = true;
      try { if (JSON.parse(readFileSync(runtimeFile, "utf8")).pid === process.pid) rmSync(runtimeFile, { force: true }); } catch { /* gone */ }
      if (sampleTimer) clearInterval(sampleTimer);
      deps.scheduler.stop();
      deps.connectSetup?.creator.stop();
      stopPendingLogins();
      hub.closeAll();
      await Promise.race([deps.scheduler.idle(), new Promise((r) => setTimeout(r, 5000))]);
      const closing = new Promise<void>((done) => server.close(() => done()));
      (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      await closing;
      await database.stop();
    },
  };
}

/**
 * E-50: one stray rejected promise must not end Searchable (Node's default), and a thrown error
 * nobody caught stops Postgres cleanly before the process exits, so no orphan is left behind.
 */
export function installCrashGuard(o: { log: (line: string) => void; stop: () => Promise<void> | undefined; exit?: (code: number) => void; timeoutMs?: number }): () => void {
  const exit = o.exit ?? ((code: number) => process.exit(code));
  let dying = false;
  const onRejection = (reason: unknown) => {
    o.log(scrub(`[search] a background task failed and was skipped: ${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}`));
  };
  const onException = (err: unknown) => {
    o.log(scrub(`[search] stopping after an unexpected error: ${err instanceof Error ? err.stack ?? err.message : String(err)}`));
    if (dying) return;
    dying = true;
    const stopping = Promise.resolve(o.stop()).catch(() => {});
    void Promise.race([stopping, new Promise((r) => setTimeout(r, o.timeoutMs ?? 20000))]).then(() => exit(1));
  };
  process.on("unhandledRejection", onRejection);
  process.on("uncaughtException", onException);
  return () => { process.off("unhandledRejection", onRejection); process.off("uncaughtException", onException); };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let started: StartedServer | null = null;
  installCrashGuard({ log: (l) => { serverLog(l); serverLog.flush(); }, stop: () => started?.stop() });
  startServer().then((s) => {
    started = s;
    const shutdown = (signal: string) => {
      serverLog(`[search] ${signal}, shutting down`);
      serverLog.flush();
      s.stop().then(() => process.exit(0), () => process.exit(1));
    };
    process.once("SIGINT", () => shutdown("SIGINT"));
    process.once("SIGTERM", () => shutdown("SIGTERM"));
  }).catch((err) => {
    console.error(`${new Date().toISOString()} ${scrub(`[search] failed to start: ${err instanceof Error ? err.message : String(err)}`)}`);
    process.exit(1);
  });
}

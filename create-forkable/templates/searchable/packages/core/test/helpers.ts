// Test helpers: a scratch schema on a test-only embedded Postgres (a tmp home and port per checkout),
// never ~/.searchable or another app's database.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import type { FixtureAnswer, FixtureRequest, FixtureTransport, SearchProfile, SettingsData } from "../src/contract.js";
import type { EngineCtx } from "../src/ctx.js";
import { bootDatabase, type BootedDatabase } from "../src/db/boot.js";
import { dropSchema } from "../src/db/client.js";
import { PGLITE_MEMORY } from "../src/db/engine.js";
import { users } from "../src/db/schema.js";
import { upsertProfileVersion, createSource } from "../src/profile/builtins.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";

/**
 * One folder per test run (E-30): every file of one `node --test` run shares its runner's pid, so
 * two runs at once never share a Postgres or kill each other's. The port is the first free one at or
 * after SEARCHABLE_TEST_PG_PORT. Folders of finished runs are swept at the next run.
 */
/**
 * Each checkout (a worktree, a fork) gets its own test Postgres: the folder name and the first port
 * come from a hash of the checkout's path, so two builders running the suites at once on one machine
 * never start on the same port or share a folder, and a run's folder says which checkout made it.
 * SEARCHABLE_TEST_HOME and SEARCHABLE_TEST_PG_PORT still win.
 */
const CHECKOUT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const CHECKOUT_KEY = createHash("sha256").update(CHECKOUT).digest("hex").slice(0, 8);
export const TEST_HOME = process.env.SEARCHABLE_TEST_HOME ?? join(tmpdir(), `search-core-test-${CHECKOUT_KEY}-${process.ppid}`);
if (!process.env.SEARCHABLE_TEST_HOME) sweepOldRuns();

function sweepOldRuns(): void {
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    for (const d of readdirSync(tmpdir())) {
      // this checkout's folders and the old unkeyed ones; another checkout sweeps its own
      const m = new RegExp(`^search-core-test-(?:${CHECKOUT_KEY}-)?(\\d+)$`).exec(d);
      if (!m || Number(m[1]) === process.ppid || alive(Number(m[1]))) continue;
      const dir = join(tmpdir(), d);
      let pg = 0;
      try { pg = Number(readFileSync(join(dir, "db", "postmaster.pid"), "utf8").split("\n")[0]); } catch { /* none */ }
      if (pg && alive(pg)) continue;
      rmSync(dir, { recursive: true, force: true });
    }
  } catch { /* best effort */ }
}
/** 56100 to 56890 in steps of 10, by checkout (clear of the app's 55441 and the smokes' 555xx); the first free port at or after it is used. */
export const TEST_PG_PORT = Number(process.env.SEARCHABLE_TEST_PG_PORT ?? 56100 + (parseInt(CHECKOUT_KEY, 16) % 80) * 10);

/** Which engine the tests run on. Tests never follow SEARCHABLE_DB: a person's own setting must not move them. */
export const TEST_ON_PGLITE = (process.env.SEARCHABLE_TEST_DB ?? "").trim().toLowerCase() === "pglite";
// a query that waits behind a transaction its own process holds open fails after 15 s instead of hanging the run
if (TEST_ON_PGLITE) process.env.SEARCHABLE_PGLITE_STALL_FAIL_MS ??= "15000";
export const TEST_ENGINE = TEST_ON_PGLITE ? { engine: "pglite" as const, pgliteDir: PGLITE_MEMORY } : { engine: "postgres" as const };

export async function testDb(name: string, opts: { keyword?: boolean } = {}): Promise<BootedDatabase & { schema: string; done(): Promise<void> }> {
  const schema = `t_${name}_${process.pid}`;
  // SEARCHABLE_TEST_DB=pglite: the same tests on PGlite, a fresh in-memory instance per test database (docs/PGLITE.md)
  const b = await bootDatabase({ home: TEST_HOME, pgPort: TEST_PG_PORT, schema, forceKeyword: opts.keyword, dbName: "search_test", ...TEST_ENGINE });
  return {
    ...b, schema,
    async done() {
      await dropSchema(b.db, schema).catch(() => {});
      await b.stop();
    },
  };
}

export type Handler = (req: FixtureRequest, n: number) => FixtureAnswer | Promise<FixtureAnswer>;

export class StubTransport implements FixtureTransport {
  calls: FixtureRequest[] = [];
  constructor(public handlers: Record<string, Handler>) {}
  async answer(req: FixtureRequest): Promise<FixtureAnswer> {
    this.calls.push(req);
    const h = this.handlers[req.actionId];
    if (!h) return { status: 404, data: { error: "no handler", actionId: req.actionId } };
    return h(req, this.calls.filter((c) => c.actionId === req.actionId).length);
  }
  count(actionId: string): number { return this.calls.filter((c) => c.actionId === actionId).length; }
}

export function makeCtx(b: { db: BootedDatabase["db"]; capability: BootedDatabase["capability"] }, transport: FixtureTransport | null, o: { now?: () => Date; settings?: SettingsData; sleeps?: number[] } = {}): EngineCtx {
  return {
    db: b.db, oneConnect: null, capability: b.capability, transport,
    settingsFor: async () => o.settings ?? SAMPLE_SETTINGS,
    emit: () => {}, log: () => {}, now: o.now ?? (() => new Date()),
    sleep: async (ms) => { o.sleeps?.push(ms); },
  };
}

export async function seedUser(db: BootedDatabase["db"], id = "usr_test"): Promise<string> {
  await db.insert(users).values({ id, name: "Dana Oyelaran", email: "dana@acme.com", isSample: true }).onConflictDoNothing();
  return id;
}

export async function seedSource(db: BootedDatabase["db"], userId: string, p: SearchProfile, connectionKey = `sample:${p.platform}`): Promise<string> {
  const v = await upsertProfileVersion(db, null, p, "builtin", "builtin");
  return createSource(db, { userId, platform: p.platform, connectionKey, connectionLabel: "test", profileId: v.profileId, versionId: v.versionId, profile: p, mode: "fixture" });
}

export async function count(db: BootedDatabase["db"], q: ReturnType<typeof sql>): Promise<number> {
  const r = await db.execute(q);
  return Number((r.rows[0] as { n: number | string }).n);
}

/** A minimal profile for engine tests (platform "testco", ids "sample::"). */
export function ticketProfile(over: Partial<SearchProfile> = {}): SearchProfile {
  return {
    $schema: "https://search.forkable.dev/schema/profile-1.json",
    id: "testco.tickets", platform: "testco", model: "tickets", kind: "record", title: "Tickets", author: "test", sampleOnly: true,
    list: {
      actionId: "sample::list", query: { updated_since: "{{ run.since | iso }}" }, resultsPath: "tickets", idPath: "id",
      pagination: { type: "cursor", next: "next_cursor", passAs: "query:cursor" }, pageSize: { param: "per_page", value: 2 },
    },
    incremental: { strategy: "watermark", field: "item.updated_at", overlap: "1m", initial: "30d" },
    deletes: { when: "item.status == 'deleted'", reconcile: "onFullPass" },
    fields: {
      title: "item.subject", body: { path: "item.description", decode: "html" },
      occurredAt: { path: "item.created_at", decode: "datetime" }, updatedAt: { path: "item.updated_at", decode: "datetime" },
      url: "https://desk.example.com/t/{{ item.id }}", status: "item.status",
    },
    entities: { refs: [{ role: "author", type: "person", address: "item.requester" }] },
    chunk: { strategy: "paragraph", maxTokens: 100 },
    ...over,
  };
}

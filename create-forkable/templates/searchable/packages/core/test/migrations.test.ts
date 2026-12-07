// E-15 (D12): fork-safe migrations. Core migrations apply by what the database has recorded, not
// by "newer than the last one", so an upstream migration that arrives with an older date after a
// fork update still runs; a fork's own migrations live in their own folder and table; a migration
// that fails leaves the database as it was and the error names it.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { sql } from "drizzle-orm";
import { migrationsFolder, runMigrations } from "../src/db/client.js";
import { MigrationError } from "../src/db/migrate.js";
import { testDb } from "./helpers.js";

type Entry = { idx: number; version: string; when: number; tag: string; breakpoints: boolean };

function addMigration(folder: string, tag: string, when: number, text: string): void {
  mkdirSync(join(folder, "meta"), { recursive: true });
  const jp = join(folder, "meta", "_journal.json");
  let j: { version: string; dialect: string; entries: Entry[] };
  try { j = JSON.parse(readFileSync(jp, "utf8")); } catch { j = { version: "7", dialect: "postgresql", entries: [] }; }
  j.entries.push({ idx: j.entries.length, version: "7", when, tag, breakpoints: true });
  writeFileSync(jp, JSON.stringify(j, null, 2));
  writeFileSync(join(folder, `${tag}.sql`), text);
}

describe("fork-safe migrations (E-15)", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let dir: string;
  let core: string;
  let local: string;
  const exists = async (t: string) => Number(((await b.db.execute(sql`select count(*)::int as n from information_schema.tables where table_schema = ${b.schema} and table_name = ${t}`)).rows[0] as { n: number }).n) > 0;

  before(async () => {
    b = await testDb("migr");
    dir = mkdtempSync(join(process.env.SEARCHABLE_TEST_HOME ?? tmpdir(), "migr-"));
    core = join(dir, "core");
    local = join(dir, "local");
    cpSync(migrationsFolder, core, { recursive: true });
  });
  after(async () => { await b.done(); rmSync(dir, { recursive: true, force: true }); });

  it("the shipped migrations are already applied: nothing runs twice", async () => {
    assert.deepEqual(await runMigrations(b.db, { schema: b.schema, folders: { core, local } }), []);
  });

  it("a fork's own migration goes in its own folder and table", async () => {
    addMigration(local, "0000_fork_notes", Date.now(), `create table fork_notes (id text primary key, body text not null);`);
    assert.deepEqual(await runMigrations(b.db, { schema: b.schema, folders: { core, local } }), ["0000_fork_notes"]);
    assert.ok(await exists("fork_notes"));
    const n = (await b.db.execute(sql.raw(`select count(*)::int as n from "${b.schema}".__search_local_migrations`))).rows[0] as { n: number };
    assert.equal(n.n, 1);
  });

  it("an upstream migration that arrives with an older date than the newest applied one still runs", async () => {
    addMigration(core, "0099_upstream_late", 1_700_000_000_000, `create table upstream_late (id text primary key);--> statement-breakpoint\ncreate index upstream_late_idx on upstream_late (id);`);
    assert.deepEqual(await runMigrations(b.db, { schema: b.schema, folders: { core, local } }), ["0099_upstream_late"]);
    assert.ok(await exists("upstream_late"));
    assert.deepEqual(await runMigrations(b.db, { schema: b.schema, folders: { core, local } }), [], "and only once");
  });

  it("a migration that fails leaves the database as it was and says which one", async () => {
    addMigration(core, "0100_broken", Date.now() + 1, `create table half_done (id text);--> statement-breakpoint\nselect * from no_such_table;`);
    await assert.rejects(runMigrations(b.db, { schema: b.schema, folders: { core, local } }), (e: unknown) => {
      assert.ok(e instanceof MigrationError);
      assert.equal(e.tag, "0100_broken");
      assert.match(e.message, /"0100_broken" did not apply/);
      assert.match(e.message, /Nothing from it was kept/);
      return true;
    });
    assert.equal(await exists("half_done"), false, "the first statement was rolled back");
  });

  it("two processes booting one database at once apply each migration once", async () => {
    const core2 = join(dir, "core2");
    cpSync(core, core2, { recursive: true });
    // drop the broken one for this run
    const jp = join(core2, "meta", "_journal.json");
    const j = JSON.parse(readFileSync(jp, "utf8"));
    j.entries = j.entries.filter((e: Entry) => e.tag !== "0100_broken");
    writeFileSync(jp, JSON.stringify(j));
    addMigration(core2, "0101_race", Date.now() + 2, `create table race_once (id text);`);
    const [a, c] = await Promise.all([runMigrations(b.db, { schema: b.schema, folders: { core: core2, local } }), runMigrations(b.db, { schema: b.schema, folders: { core: core2, local } })]);
    assert.deepEqual([...a, ...c], ["0101_race"]);
  });
});

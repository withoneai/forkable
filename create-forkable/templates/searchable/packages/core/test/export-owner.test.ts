// Audit 6.2 #3: export and delete authorization by stored data, a person's export scoped to their
// own rows, and no sign-in material in any export. On PGlite in memory, so it needs no Postgres.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { bootDatabase } from "../src/db/boot.js";
import { PGLITE_MEMORY } from "../src/db/engine.js";
import { AccountsBusy, CREDENTIAL_TABLES, deleteEverything, EXPORT_FORMAT, exportData, hasRealPerson, importData, OthersHere, realPeople, withAccountsLock } from "../src/data/portable.js";

const home = mkdtempSync(join(process.env.SEARCHABLE_TEST_HOME ?? tmpdir(), "export-owner-"));
after(() => rmSync(home, { recursive: true, force: true }));

describe("export and delete (audit 6.2 #3)", () => {
  it("real data counts after the grant is gone; a person's export holds their rows only and no sign-in material", async () => {
    const b = await bootDatabase({ home, engine: "pglite", pgliteDir: PGLITE_MEMORY });
    try {
      const run = (text: string) => b.db.$client.query(text);
      await run(`insert into users (id, is_sample) values ('usr_sample', true)`);
      await run(`insert into settings (user_id, data) values ('usr_sample', '{}')`);
      assert.equal(await hasRealPerson(b.db), false, "only the sample: no real person");

      // Alice signed in, then One ended her grant: connect_users is gone, the pair is ended, her data stays
      await run(`insert into users (id, one_user_id, email) values ('usr_alice', 'one-alice', 'alice@acme.com')`);
      await run(`insert into settings (user_id, data) values ('usr_alice', '{"who":"alice"}')`);
      await run(`insert into connect_tokens (user_id, sealed, ended_reason) values ('usr_alice', null, 'ended')`);
      await run(`insert into sessions (sid, user_id) values ('h:alice', 'usr_alice')`);
      await run(`insert into oauth_tokens (token_hash, kind, client_id, user_id, family_id, scopes, expires_at) values ('th1', 'access', 'agc_1', 'usr_alice', 'f1', '[]', now() + interval '1 hour')`);
      assert.equal(await hasRealPerson(b.db), true, "a person whose grant ended still owns their index");
      assert.deepEqual(await realPeople(b.db), ["usr_alice"]);

      // a blank account (made for a browser before sign-in) is not a real person
      await run(`insert into users (id) values ('usr_blank')`);
      assert.deepEqual(await realPeople(b.db), ["usr_alice"]);

      await run(`insert into users (id, one_user_id) values ('usr_bob', 'one-bob')`);
      await run(`insert into settings (user_id, data) values ('usr_bob', '{"who":"bob"}')`);
      await run(`insert into connect_tokens (user_id, sealed) values ('usr_bob', 'v1.sealed-bob')`);

      // audit 3 Medium 4: One's catalog cache, filled through someone's grant, is in no owner's export
      await run(`insert into catalog_cache (key, data) values ('actions2:bobs-crm', '[]')`);

      const lines: string[] = [];
      const header = await exportData(b.db, (l) => { lines.push(l); }, { owner: "usr_alice" });
      assert.ok(!("catalog_cache" in header.tables) && !lines.join("\n").includes("bobs-crm"), "no catalog cache in a person's export");
      const rows = lines.slice(1).map((l) => JSON.parse(l) as { t: string; r: Record<string, unknown> });
      for (const t of CREDENTIAL_TABLES) assert.ok(!(t in header.tables), `${t} is not in the export`);
      assert.ok(!rows.some((r) => CREDENTIAL_TABLES.has(r.t)), "no credential rows");
      assert.deepEqual(rows.filter((r) => r.t === "users").map((r) => r.r.id), ["usr_alice"], "only Alice's account");
      assert.deepEqual(rows.filter((r) => r.t === "settings").map((r) => r.r.user_id), ["usr_alice"], "only Alice's settings");
      assert.ok(!lines.join("\n").includes("v1.sealed-bob"), "no sealed pair of anyone");

      const all: string[] = [];
      await exportData(b.db, (l) => { all.push(l); });
      assert.ok(!all.slice(1).some((l) => CREDENTIAL_TABLES.has((JSON.parse(l) as { t: string }).t)), "a whole-install export carries no credentials either");
      assert.ok(CREDENTIAL_TABLES.has("connect_users"), "sign-in markers are sign-in material (audit 2)");
    } finally { await b.stop(); }
  });

  it("an import never restores sign-in markers or credentials, older archives included (audit 2)", async () => {
    const h2 = mkdtempSync(join(process.env.SEARCHABLE_TEST_HOME ?? tmpdir(), "export-owner-imp-"));
    const b = await bootDatabase({ home: h2, engine: "pglite", pgliteDir: PGLITE_MEMORY });
    try {
      const header = { format: EXPORT_FORMAT, version: "0.2.0", exportedAt: new Date().toISOString(), migrations: [], tables: {}, vectors: false };
      const lines = [
        JSON.stringify(header),
        JSON.stringify({ t: "users", r: { id: "usr_old", one_user_id: "one-old", is_sample: false } }),
        JSON.stringify({ t: "connect_users", r: { user_id: "usr_old", reference: "cu_old", connect_user_id: "cu_old" } }),
        JSON.stringify({ t: "sessions", r: { sid: "h:old", user_id: "usr_old" } }),
      ];
      async function* gen() { for (const l of lines) yield l; }
      const r = await importData(b.db, gen());
      const users = (await b.db.$client.query("select id, one_user_id from users")).rows;
      const markers = (await b.db.$client.query("select count(*)::int as n from connect_users")).rows[0].n;
      const sessions = (await b.db.$client.query("select count(*)::int as n from sessions")).rows[0].n;
      assert.equal(users.length, 1, "the account and its stable identity are kept");
      assert.equal(users[0].one_user_id, "one-old");
      assert.equal(markers, 0, "no sign-in marker restored");
      assert.equal(sessions, 0, "no session restored");
      assert.ok(!("connect_users" in r.imported) || r.imported.connect_users === 0);
    } finally { await b.stop(); rmSync(h2, { recursive: true, force: true }); }
  });

  it("the sample's export holds the sample's rows only; delete everything rechecks inside its wipe and shares the accounts lock (audit 2 H3)", async () => {
    const h3 = mkdtempSync(join(process.env.SEARCHABLE_TEST_HOME ?? tmpdir(), "export-owner-h3-"));
    const b = await bootDatabase({ home: h3, engine: "pglite", pgliteDir: PGLITE_MEMORY });
    try {
      const run = (text: string) => b.db.$client.query(text);
      await run(`insert into users (id, is_sample) values ('usr_sample', true)`);
      await run(`insert into settings (user_id, data) values ('usr_sample', '{"who":"sample"}')`);
      // a real person signed in after the sample's guard ran
      await run(`insert into users (id, one_user_id) values ('usr_carol', 'one-carol')`);
      await run(`insert into settings (user_id, data) values ('usr_carol', '{"who":"carol"}')`);
      const lines: string[] = [];
      await exportData(b.db, (l) => { lines.push(l); }, { owner: "usr_sample" });
      const rows = lines.slice(1).map((l) => JSON.parse(l) as { t: string; r: Record<string, unknown> });
      assert.deepEqual(rows.filter((r) => r.t === "users").map((r) => r.r.id), ["usr_sample"], "the sample's export never carries a real account");
      assert.ok(!lines.join("\n").includes("carol"), "nothing of Carol's");

      // a delete asked by someone else, with Carol here, changes nothing
      await assert.rejects(deleteEverything(b.db, { onlyOwner: "usr_dave" }), (e: unknown) => e instanceof OthersHere && e.owners.includes("usr_carol"));
      assert.equal((await run(`select count(*)::int as n from users`)).rows[0].n, 2, "the refused wipe left every row");
      // Carol deleting is allowed (she is the only real person)
      const r = await deleteEverything(b.db, { onlyOwner: "usr_carol" });
      assert.ok(r.rows >= 4);
      assert.equal((await run(`select count(*)::int as n from users`)).rows[0].n, 0);

      // the accounts lock: while a sign-in holds it, a delete waits (here: gives up after its timeout)
      let release!: () => void;
      const held = withAccountsLock(b.db, () => new Promise<void>((ok) => { release = ok; }));
      await new Promise((r) => setTimeout(r, 20));
      await assert.rejects(withAccountsLock(b.db, async () => "wiped", 200), (e: unknown) => e instanceof AccountsBusy);
      release();
      await held;
      assert.equal(await withAccountsLock(b.db, async () => "wiped", 200), "wiped", "free again once the sign-in ends");
    } finally { await b.stop(); rmSync(h3, { recursive: true, force: true }); }
  });
});

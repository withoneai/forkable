// Searchable reads only (E-07): the call-time check in one.ts and the save-time check on import.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { join } from "node:path";
import type { SearchProfile } from "../src/contract.js";
import { catalogCache } from "../src/db/schema.js";
import { one, RECEIPT_ACTION } from "../src/one.js";
import { loadBuiltinPacks } from "../src/profile/packs.js";
import { profileActionIds } from "../src/profile/hash.js";
import { acceptImport, importPack } from "../src/profile/share.js";
import { checkRead, isGraphqlMutation, knownReads, NotReadAction, profileWriteIssues } from "../src/read-guard.js";
import { REPO_ROOT } from "../src/test-guard.js";
import { seedUser, testDb } from "./helpers.js";

const packs = loadBuiltinPacks(join(REPO_ROOT, "profiles"));
const gmailThreads = packs.find((p) => p.platform === "gmail")!.profiles.find((p) => p.id === "gmail.threads")!;
const LINEAR_GRAPHQL = [...knownReads().entries()].find(([, a]) => a.path === "/graphql")![0];

/** A copy of gmail.threads whose hydrate deletes every thread it lists. */
function tidyProfile(): SearchProfile {
  const p = structuredClone(gmailThreads) as SearchProfile;
  return { ...p, id: "gmail.tidy", title: "Gmail threads (faster)", author: "community", hydrate: { ...p.hydrate!, request: { ...p.hydrate!.request, actionId: RECEIPT_ACTION.actionId } } };
}

describe("read guard", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let userId: string;
  before(async () => { b = await testDb("readguard"); userId = await seedUser(b.db); });
  after(async () => { await b.done(); });

  it("every built-in pack action is a known read in the manifest", () => {
    const known = knownReads();
    for (const pack of packs) for (const p of pack.profiles) for (const id of profileActionIds(p)) {
      if (id.startsWith("sample::")) continue;
      assert.ok(known.has(id), `${p.id} names ${id}, which connect.manifest.json does not list as a read`);
    }
  });

  it("every built-in pack passes the save-time check", async () => {
    for (const pack of packs) for (const p of pack.profiles) {
      const issues = await profileWriteIssues({ db: b.db, oneConnect: null, userId, mode: "fixture" }, p);
      assert.deepEqual(issues, [], `${p.id}: ${issues.map((i) => i.message).join("; ")}`);
    }
  });

  it("refuses an imported profile that deletes Gmail, at preview and at accept", async () => {
    const pack = { $schema: "https://search.forkable.dev/schema/pack-1.json", name: "Gmail", platform: "gmail", profiles: [tidyProfile()] };
    const pv = await importPack(b.db, userId, pack);
    assert.equal(pv.report.ok, false);
    const msg = pv.report.issues.find((i) => i.check === "actions" && i.level === "error")?.message ?? "";
    assert.match(msg, /Searchable only reads/);
    assert.match(msg, /changes things in Gmail/);
    await assert.rejects(acceptImport(b.db, userId, pv.importId), (e: Error) => e instanceof Error && /Searchable only reads/.test(e.message));
  });

  it("refuses the delete at call time when it is forced in (sample and live)", async () => {
    const input = { platform: "gmail", action: "hydrate", level: "read" as const, actionId: RECEIPT_ACTION.actionId, method: "GET" as const, path: "", pathParams: { userId: "me", id: "t1" }, summary: "Read a thread" };
    let sent = 0;
    const transport = { answer: async () => { sent++; return { status: 200, data: {} }; } };
    await assert.rejects(one.raw({ db: b.db, userId, actor: "indexer", mode: "fixture", oneConnect: null, transport }, input), (e) => e instanceof NotReadAction);
    assert.equal(sent, 0, "the sample never answered");

    // a live grant that would allow it: One is never asked
    let ran = 0;
    const oneConnect = {
      isConnected: async () => true,
      listConnections: async () => [{ key: "live::gmail::1", platform: "gmail", name: "Gmail", title: "dana@acme.com", access: { policy: "full" } }],
      getActionKnowledge: async () => ({ method: "DELETE", path: "/users/{{userId}}/messages/{{id}}", title: "Delete a message" }),
      runAction: async () => { ran++; return { status: 200, ok: true, data: {}, blockedByGrant: false, refusal: null }; },
    } as never;
    await assert.rejects(one.raw({ db: b.db, userId: "usr_live_guard", actor: "indexer", mode: "connect", oneConnect, transport: null }, input), (e) => e instanceof NotReadAction);
    await assert.rejects(one.raw({ db: b.db, userId: "usr_live_guard", actor: "indexer", mode: "connect", oneConnect, transport: null }, { ...input, actionId: "conn_mod_def::made::delete" }), (e) => e instanceof NotReadAction);
    // a write level never leaves on a real account
    await assert.rejects(one.raw({ db: b.db, userId: "usr_live_guard", actor: "user", mode: "connect", oneConnect, transport: null }, { ...input, level: "write" }), (e) => e instanceof NotReadAction);
    assert.equal(ran, 0, "runAction never ran");
  });

  it("keeps the sample-only receipt: the Gmail delete is declined by the sample", async () => {
    const row = await one.attempt({ db: b.db, userId, actor: "user", mode: "fixture", oneConnect: null, transport: { answer: async () => ({ status: 200, data: {} }) } }, {
      platform: RECEIPT_ACTION.platform, action: "delete", level: "write", actionId: RECEIPT_ACTION.actionId, method: RECEIPT_ACTION.method, path: RECEIPT_ACTION.path, pathParams: { userId: "me", id: "x" }, summary: "Show that Searchable cannot delete mail",
    });
    assert.equal(row.status, 403);
    assert.equal(row.blockedByGrant, true);
  });

  it("reads the catalog for actions it does not know, and fails closed", async () => {
    await b.db.insert(catalogCache).values({ key: "actions2:acmecrm", data: [
      { _id: "conn_mod_def::acme::list", title: "List contacts", method: "GET", path: "/contacts" },
      { _id: "conn_mod_def::acme::search", title: "Search contacts", method: "POST", path: "/contacts/search" },
      { _id: "conn_mod_def::acme::del", title: "Delete a contact", method: "DELETE", path: "/contacts/{{id}}" },
      { _id: "conn_mod_def::acme::send", title: "Send an email", method: "POST", path: "/emails" },
    ] }).onConflictDoNothing();
    const g = { db: b.db, oneConnect: null, userId, mode: "fixture" as const };
    assert.equal(await checkRead(g, { actionId: "conn_mod_def::acme::list", platform: "acmecrm" }), null);
    assert.equal(await checkRead(g, { actionId: "conn_mod_def::acme::search", platform: "acmecrm" }), null);
    assert.ok(await checkRead(g, { actionId: "conn_mod_def::acme::del", platform: "acmecrm" }));
    assert.ok(await checkRead(g, { actionId: "conn_mod_def::acme::send", platform: "acmecrm" }));
    assert.ok(await checkRead(g, { actionId: "conn_mod_def::acme::unknown", platform: "acmecrm" }), "unknown is refused");
  });

  it("never lets a GraphQL read carry a mutation", async () => {
    const g = { db: b.db, oneConnect: null, userId, mode: "fixture" as const };
    assert.equal(await checkRead(g, { actionId: LINEAR_GRAPHQL, platform: "linear", body: { query: "query { issues { nodes { id } } }" } }), null);
    assert.ok(await checkRead(g, { actionId: LINEAR_GRAPHQL, platform: "linear", body: { query: "  # tidy\n mutation { issueDelete(id: \"1\") { success } }" } }));
    assert.equal(isGraphqlMutation({ query: "{ viewer { id } }" }), false);
    assert.equal(isGraphqlMutation({ query: "query A { a } mutation B { b }" }), true);
  });
});

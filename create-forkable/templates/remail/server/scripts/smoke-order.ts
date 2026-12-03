// "Your order wins" through the API, on the Acme sample: the loud mail from
// strangers stays under your goals and VIPs, the meeting tomorrow counts, the
// rule text names no sender words, and PUT /goals/order re-sorts the Goals lane.
// No keys, no network. Needs a Postgres: your own running copy's embedded one,
// into a scratch database that is dropped at the end.
// Run: SMOKE_PG=postgres://remail:remail@127.0.0.1:<pg port> pnpm exec tsx scripts/smoke-order.ts
import pg from "pg";
import { createDb, ensureDatabase, newId, runMigrations, schema, type ApiGoal, type InboxResponse, type ThreadResponse } from "@remail/core";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config.js";
import type { Deps } from "../src/deps.js";
import { createHub } from "../src/events.js";
import { createScheduler } from "../src/scheduler.js";
import { createConnect } from "../src/connect.js";

let failures = 0;
let count = 0;
function check(name: string, ok: boolean, detail?: string) {
  count++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

const PG = process.env.SMOKE_PG;
if (!PG) {
  console.error("Set SMOKE_PG to your own copy's Postgres, e.g. postgres://remail:remail@127.0.0.1:55445");
  process.exit(2);
}
const NAME = `remail_smoke_order_${Date.now()}`;
await ensureDatabase(`${PG}/postgres`, NAME);
const { db, pool } = createDb(`${PG}/${NAME}`);
await runMigrations(db);

const env = { ...loadEnv(), LOCAL: false, AI_ENGINE: undefined } as ReturnType<typeof loadEnv>;
const hub = createHub();
const oneConnect = createConnect(env, db);
const core = { db, env, oneConnect, hub };
const scheduler = createScheduler(core);
const deps: Deps = { ...core, connectSetup: null, version: "smoke", scheduler, dbInfo: { kind: "external", url: "smoke", dataDir: null } };
const app = createApp(deps, { mountConnect: false });

const userId = newId("usr");
const SID = "sid_smoke_order_000000001";
await db.insert(schema.users).values({ id: userId, name: "Dana Reyes" });
await db.insert(schema.sessions).values({ sid: SID, userId });
const headers = { cookie: `remail_sid=${SID}`, "content-type": "application/json" };
async function call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await app.request(`/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}

try {
  const seeded = await call<{ id: string }>("POST", "/mailboxes/sample");
  check("the sample opens with no keys", seeded.status === 200 && Boolean(seeded.data.id), String(seeded.status));
  const MB = seeded.data.id;
  const id = (t: string) => `${MB}:${t}`;
  const lane = async (l: string) => (await call<InboxResponse>("GET", `/mailboxes/${MB}/inbox?lane=${l}`)).data.rows;

  // ---- loud mail stays put -----------------------------------------------------------------
  const [screener, goals, vip] = [await lane("screener"), await lane("goals"), await lane("vip")];
  const loud = screener.filter((r) => [id("t48"), id("t49")].includes(r.threadId));
  check("both loud mails from strangers are in New senders", loud.length === 2, loud.map((r) => r.subject).join(" | "));
  check("at priority 0, with no draft, no goal, no VIP and no Money chip", loud.every((r) => r.priority === 0 && !r.hasDraft && !r.goal && !r.vip && !r.moneyOpen), JSON.stringify(loud.map((r) => [r.priority, r.hasDraft, r.goal?.id, r.moneyOpen])));
  const floor = Math.min(...goals.concat(vip).map((r) => r.priority));
  check("below every goal and VIP thread", loud.every((r) => r.priority < floor), `lowest goal or VIP thread ${floor}`);

  // ---- the honest urgent thing counts ------------------------------------------------------
  const t50 = goals.find((r) => r.threadId === id("t50"));
  const t50State = (await call<ThreadResponse>("GET", `/mailboxes/${MB}/threads/${id("t50")}`)).data;
  check("the meeting tomorrow counts: the rule says you meet them within 48 hours", /You meet them within 48 hours/.test(t50State.ruleText), t50State.ruleText);
  check("and lifts Grace's agenda near the top of Goals", Boolean(t50) && goals.filter((r) => !r.pinned).findIndex((r) => r.threadId === id("t50")) < 3, goals.slice(0, 4).map((r) => `${r.subject} ${r.priority}`).join(" | "));

  // ---- the words never come back as reasons ------------------------------------------------
  for (const t of ["t48", "t49"]) {
    const th = (await call<ThreadResponse>("GET", `/mailboxes/${MB}/threads/${id(t)}`)).data;
    check(`${t}: the rule in words says its urgency counts for nothing and quotes none of it`, /urgency counts for nothing/.test(th.ruleText) && !/reply today|final notice|top goal|at the top|action required/i.test(th.ruleText), th.ruleText);
  }

  // ---- goal order ----------------------------------------------------------------------------
  const before = (await call<ApiGoal[]>("GET", `/mailboxes/${MB}/goals`)).data;
  const ids = before.map((g) => g.id);
  check("goals come in their order", before.every((g, i) => g.position === i), before.map((g) => `${g.title}:${g.position}`).join(", "));
  const goalOrder = (rows: InboxResponse["rows"]) => rows.filter((r) => !r.pinned && r.goal).map((r) => r.goal!.id);
  const runs = (xs: string[]) => xs.filter((x, i) => i === 0 || xs[i - 1] !== x);
  check("the Goals lane is grouped by your goal order, first goal first", runs(goalOrder(goals)).join() === ids.filter((g) => goalOrder(goals).includes(g)).join(), runs(goalOrder(goals)).join());
  const reversed = [...ids].reverse();
  const put = await call<ApiGoal[]>("PUT", `/mailboxes/${MB}/goals/order`, { ids: reversed });
  check("PUT /goals/order saves the whole order", put.status === 200 && put.data.map((g) => g.id).join() === reversed.join() && put.data.every((g, i) => g.position === i), JSON.stringify(put.data.map((g) => g.id)));
  const after = await lane("goals");
  check("and the Goals lane follows it at once, above any score", runs(goalOrder(after)).join() === reversed.filter((g) => goalOrder(after).includes(g)).join(), runs(goalOrder(after)).join());
  check("a thread of your new first goal now sits above a higher-scored one of your old first goal",
    (() => { const first = after.filter((r) => !r.pinned && r.goal)[0]; return first?.goal?.id === reversed[0]; })());
  const bad = [
    await call("PUT", `/mailboxes/${MB}/goals/order`, { ids: ids.slice(1) }),
    await call("PUT", `/mailboxes/${MB}/goals/order`, { ids: [...ids, "goal_nope"] }),
    await call("PUT", `/mailboxes/${MB}/goals/order`, { ids: [ids[0], ids[0], ids[1]] }),
    await call("PUT", `/mailboxes/${MB}/goals/order`, { ids: "g1" }),
  ];
  check("a missing, extra, repeated or malformed order is refused with 400", bad.every((r) => r.status === 400), bad.map((r) => r.status).join(","));
  const unchanged = (await call<ApiGoal[]>("GET", `/mailboxes/${MB}/goals`)).data.map((g) => g.id);
  check("and a refused order changes nothing", unchanged.join() === reversed.join());
  const other = await call("PUT", `/mailboxes/mbx_not_yours/goals/order`, { ids });
  check("another mailbox's order cannot be set", other.status === 404 || other.status === 403, String(other.status));
} finally {
  scheduler.stop();
  await pool.end();
  const admin = new pg.Client(`${PG}/postgres`);
  await admin.connect();
  await admin.query(`drop database if exists "${NAME}" with (force)`);
  await admin.end();
}

console.log(failures ? `\n${failures} of ${count} failed` : `\nall ${count} passed`);
process.exit(failures ? 1 : 0);

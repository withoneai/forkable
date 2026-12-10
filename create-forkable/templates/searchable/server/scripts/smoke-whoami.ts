// Sign in with One on a stubbed grant (Rill's smoke-whoami pattern): the callback,
// whoami naming the account, the account merge by cu_, One user id and email,
// and one source per indexable connection x enabled built-in. No network, no
// Connect app, no keys: a tmp SEARCHABLE_HOME and its own Postgres and server ports.
//
//   pnpm --filter @searchable/server smoke:whoami

// Must stay the first import: fails the run if it touches the repo's Connect ask or .env.
import "@searchable/core/test-guard";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { dbSchema, newId, type OneConnectKeyClient } from "@searchable/core";
import { onConnected } from "../src/connect.js";
import { startServer } from "../src/node.js";
import { hashStoredSessions, sidKey, userForSid } from "../src/session.js";

const { users, sessions, connectUsers, sources } = dbSchema;
const PORT = Number(process.env.SMOKE_PORT ?? 52378);
const home = mkdtempSync(join(tmpdir(), "search-smoke-whoami-"));
let failures = 0, passed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail !== undefined ? `  (${JSON.stringify(detail)})` : ""}`);
};

const server = await startServer({ env: { CONNECT: "own", HOME: home, PORT, PG_PORT: Number(process.env.SMOKE_PG_PORT ?? 55452), SECRETS: "file", ENV_DIR: home, UI_URL: undefined, ONE_CLIENT_ID: undefined }, serveUi: false, startScheduler: false, log: () => {} });
// audit 3 High 5: a sign-in counts only on the app this server runs; the stub own app is "smoke-own-app"
server.deps.env.ONE_CLIENT_ID = "smoke-own-app";
const { deps } = server;
const db = deps.db;
const kicked: { id: string; trigger: string }[] = [];
deps.scheduler.kick = async (id, opts) => { kicked.push({ id, trigger: opts.trigger }); return null; };

let whoamiStatus = 200;
const calls: string[] = [];
function stubGrant(cu: string, who = { id: "6f0c1d2e-0000-4000-8000-000000000001", name: "Dana Oyelaran", email: "Dana@Acme.com" }): OneConnectKeyClient {
  return {
    async fetch(_u: string, path: string) {
      calls.push(path);
      if (whoamiStatus !== 200) return new Response("{}", { status: whoamiStatus });
      if (path === "/users/me") return Response.json({ id: who.id, avatar: "https://lh3.example/dana.png", email: who.email, firstName: "Dana", lastName: "Oyelaran" });
      return Response.json({ user: who, organization: null, project: null });
    },
    async isConnected() { return true; },
    async listConnections() {
      return [
        { key: "live::gmail::default::abc", platform: "gmail", title: "dana@acme.com", access: { policy: "full" } },
        { key: "live::hubspot::default::def", platform: "hubspot", title: "Acme HubSpot", access: { policy: "full" } },
        { key: "live::anthropic::default::ghi", platform: "anthropic", title: "Anthropic", access: { policy: "full" } },
      ];
    },
    async runAction() { return { ok: true, status: 200, blockedByGrant: false, refusal: null, data: {} }; },
    getConnectUserId: async () => cu,
    async startAuthorization() { return { redirectUrl: "https://connect.withone.ai/authorize?stub=1", cookie: { name: "one_connect_tx", value: "tx", options: { httpOnly: true, secure: false, sameSite: "lax", maxAge: 600, path: "/" } } }; },
    async completeAuthorization(input: { userId: string }) {
      // what the real key-mode store writes for a staged id (audit 2 H2)
      await db.insert(connectUsers).values({ userId: input.userId, reference: input.userId.startsWith("stg_") ? `staged:ref:${cu}` : `ref:${cu}`, connectUserId: cu, clientId: "smoke-own-app" }).onConflictDoNothing();
      return { outcome: "connected", redirectUrl: "/?one_connect=success", clearCookieName: "one_connect_tx" };
    },
    async disconnect() {},
  } as unknown as OneConnectKeyClient;
}

/**
 * A sign-in the way the callback stages it (audit 2 H2): the grant under a fresh stg_ id with the staged
 * marker, no account row, then onConnected. `fresh` is the account it landed on; `staged` the stage id.
 */
async function signIn(cu: string, who?: Parameters<typeof stubGrant>[1], opts: { oauth?: boolean; reference?: string } = {}): Promise<{ fresh: string; staged: string; result: Awaited<ReturnType<typeof onConnected>> }> {
  const staged = newId("stg");
  await db.insert(connectUsers).values({ userId: staged, reference: `staged:${opts.reference ?? `ref:${cu}`}`, connectUserId: cu, clientId: "smoke-own-app" });
  deps.oneConnect = stubGrant(cu, who);
  const result = await onConnected(deps, staged, { oauth: opts.oauth });
  return { fresh: result.userId, staged, result };
}

try {
  // 1. First sign-in.
  const a = await signIn("cu_one");
  const [u] = await db.select().from(users).where(eq(users.id, a.fresh));
  check("whoami names the account", u?.name === "Dana Oyelaran", u?.name);
  check("the account email is lowercased", u?.email === "dana@acme.com", u?.email);
  check("the picture comes from /users/me", u?.avatarUrl === "https://lh3.example/dana.png");
  check("whoami's id is stored as oneUserId", u?.oneUserId === "6f0c1d2e-0000-4000-8000-000000000001");
  check("whoami and /users/me were called without /v1", calls.includes("/users/whoami") && calls.includes("/users/me"), calls);
  const s1 = await db.select().from(sources).where(eq(sources.userId, a.fresh));
  const plats = [...new Set(s1.map((s) => s.platform))].sort();
  check("one source per indexable connection x enabled built-in", plats.join(",") === "gmail,hubspot" && s1.length >= 5, s1.map((s) => s.connectionKey));
  check("sources are connect mode on the grant's connection keys", s1.every((s) => s.mode === "connect" && s.connectionKey.startsWith("live::")));
  check("no source for an AI platform", !s1.some((s) => s.platform === "anthropic"));
  check("a first run was kicked for every source", s1.every((s) => kicked.some((k) => k.id === s.id && k.trigger === "first")), kicked.length);

  // 2. Second device, a new cu_, the same One user id: merged into the first account.
  kicked.length = 0;
  const b = await signIn("cu_two");
  check("the second device merges by One user id", b.result.merged && b.result.userId === a.fresh, b.result);
  check("audit 2 H2: the stage left nothing behind", (await db.select().from(users).where(eq(users.id, b.staged))).length === 0 && (await db.select().from(connectUsers).where(eq(connectUsers.userId, b.staged))).length === 0);
  const s2 = await db.select().from(sources).where(eq(sources.userId, a.fresh));
  check("sources are not duplicated", s2.length === s1.length, s2.length);

  // 3. Same cu_ again (a third browser): merged by cu_.
  const c3 = await signIn("cu_one");
  check("merged by cu_", c3.result.merged && c3.result.userId === a.fresh);

  // 4. A different One user id with the same email: never merged (audit 6.2 #4).
  const d = await signIn("cu_four", { id: "other-one-id", name: "Dana O.", email: "dana@acme.com" });
  check("#4: a matching email with another One user id is not merged", !d.result.merged && d.fresh !== a.fresh, d.result);

  // 4c. The same cu_ but another One user id: conflicting stable ids never merge.
  const conflict = await signIn("cu_one", { id: "someone-else-id", name: "Not Dana", email: "notdana@acme.com" });
  check("#4: a cu_ match whose account names another One user is not merged", !conflict.result.merged && conflict.fresh !== a.fresh, conflict.result);

  // 4d. An older account with only an email (no One user id) is not merged, and the log says so.
  const legacy = newId("usr");
  await db.insert(users).values({ id: legacy, email: "lena@acme.com" });
  const lines: string[] = [];
  const keepLog = deps.log;
  deps.log = (l: string) => { lines.push(l); keepLog(l); };
  const lena = await signIn("cu_lena", { id: "lena-id", name: "Lena", email: "lena@acme.com" });
  deps.log = keepLog;
  check("#4: an email-only older account is not merged", !lena.result.merged && lena.fresh !== legacy, lena.result);
  check("#4: the log says why", lines.some((l) => /older account has this email but no One user id/.test(l)), lines);

  // 4b. A CLI or MCP sign-in (OAuth consent) merges into the account but keeps its grant reference (D41);
  // a web sign-in replaces it.
  const [before] = await db.select().from(connectUsers).where(eq(connectUsers.userId, a.fresh));
  const cli = await signIn("cu_one", undefined, { oauth: true, reference: "ref:cu_one;org=other-space" });
  const [kept] = await db.select().from(connectUsers).where(eq(connectUsers.userId, a.fresh));
  check("a CLI sign-in merges into the account", cli.result.merged && cli.result.userId === a.fresh, cli.result);
  check("a CLI sign-in keeps the account's grant reference", kept?.reference === before?.reference, { before: before?.reference, after: kept?.reference });
  check("the CLI sign-in's own reference row is gone", (await db.select().from(connectUsers).where(eq(connectUsers.userId, cli.staged))).length === 0);
  const web = await signIn("cu_one", undefined, { reference: "ref:cu_one;org=web-space" });
  const [replaced] = await db.select().from(connectUsers).where(eq(connectUsers.userId, a.fresh));
  check("a web sign-in still replaces it", web.result.merged && replaced?.reference === "ref:cu_one;org=web-space", replaced?.reference);
  await db.update(connectUsers).set({ reference: before!.reference }).where(eq(connectUsers.userId, a.fresh));

  // 5. Someone else: a new account, its own sources.
  const e = await signIn("cu_five", { id: "mia-id", name: "Mia Park", email: "mia@acme.com" });
  check("another person gets their own account", !e.result.merged && e.fresh !== a.fresh && !e.fresh.startsWith("stg_"));
  check("with their own sources", (await db.select().from(sources).where(eq(sources.userId, e.fresh))).length === s1.length);

  // 6. whoami down: who signed in is unknown, so the sign-in is refused and the grant dropped (audit 6.2 #1).
  whoamiStatus = 403;
  const f = await signIn("cu_six");
  check("#1: whoami failing refuses the sign-in (fail closed)", f.result.refused === "identity_unknown", f.result);
  check("#1: the refused grant is dropped", (await db.select().from(connectUsers).where(eq(connectUsers.userId, f.staged))).length === 0);
  check("#1: and no sources are made, no account either", (await db.select().from(sources).where(eq(sources.userId, f.staged))).length === 0 && (await db.select().from(users).where(eq(users.id, f.staged))).length === 0);
  whoamiStatus = 200;

  // 7. The HTTP legs: a sample session signing in gets a fresh account, the callback runs onConnected.
  const base = `http://127.0.0.1:${PORT}`;
  let cookie = "";
  const req = async (method: string, path: string) => {
    const res = await fetch(`${base}${path}`, { method, redirect: "manual", headers: cookie ? { cookie } : {} });
    for (const c of res.headers.getSetCookie()) if (c.startsWith("search_sid=")) cookie = c.split(";")[0]!;
    return res;
  };
  await req("POST", "/api/v1/sources/sample");
  const sid = cookie.split("=")[1]!;
  deps.oneConnect = stubGrant("cu_seven", { id: "theo-id", name: "Theo Lund", email: "theo@acme.com" });
  const auth = await req("GET", "/api/one/authorize");
  check("authorize redirects to One and sets the flow cookie", auth.status === 302 && auth.headers.get("location")?.startsWith("https://connect.withone.ai/") === true && auth.headers.getSetCookie().some((c) => c.startsWith("one_connect_tx=")));
  const [sess7] = await db.select().from(sessions).where(eq(sessions.sid, sidKey(sid)));
  {
    // a session an older Searchable stored in the clear keeps working once hashed
    const old = `sid_${newId("usr").slice(4)}oldclearsession`;
    await db.insert(sessions).values({ sid: old, userId: "usr_sample" }).onConflictDoNothing();
    const n = await hashStoredSessions(db);
    const back = await userForSid(db, old);
    check("clear session rows are hashed at boot and still sign in", n >= 1 && back?.id === "usr_sample" && !(await db.select().from(sessions)).some((r) => !r.sid.startsWith("h:")), { n, back: back?.id });
  }
  check("the session row holds a hash, never the cookie (E-55)", !!sess7 && sess7.sid.startsWith("h:") && !(await db.select().from(sessions)).some((r) => r.sid === sid));
  check("a sample session signing in is moved off the shared sample user", !!sess7 && sess7.userId !== "usr_sample", sess7);
  const cb = await req("GET", "/api/one/callback?code=c&state=s");
  check("the callback redirects to the app", cb.status === 302 && cb.headers.get("location") === "/?one_connect=success", cb.headers.get("location"));
  const me = await (await req("GET", "/api/v1/me")).json() as { signedIn: boolean; user: { name: string; isSample: boolean } | null };
  check("after the callback the session is Theo, signed in, not the sample", me.signedIn && me.user?.name === "Theo Lund" && !me.user.isSample, me);
  const sidNow = cookie.split("=")[1]!;
  check("audit 2 H5: the callback minted a fresh session id", sidNow !== sid);
  check("audit 2 H5: the old session row is gone", (await db.select().from(sessions).where(eq(sessions.sid, sidKey(sid)))).length === 0);
  const [sessTheo] = await db.select().from(sessions).where(eq(sessions.sid, sidKey(sidNow)));
  const theo = sessTheo!.userId;
  check("#1: the blank account made at authorize was not kept", (await db.select().from(users).where(eq(users.id, sess7!.userId))).length === 0 || theo === sess7!.userId);
  // the callback redirects first and makes the sources right after (B-16): wait for them
  let theoSources = await db.select().from(sources).where(and(eq(sources.userId, theo)));
  for (let i = 0; i < 50 && theoSources.length < s1.length; i++) { await new Promise((r) => setTimeout(r, 100)); theoSources = await db.select().from(sources).where(and(eq(sources.userId, theo))); }
  check("the callback created Theo's sources", theoSources.length === s1.length, theoSources.length);

  // 8. Audit 6.2 #1: another person signs in on Theo's browser. Theo's account, grant and other
  // sessions stay as they were; only this browser's session moves to the new person.
  await db.insert(sessions).values({ sid: sidKey("sid_theo_other_device_0001"), userId: theo });
  const [theoGrant] = await db.select().from(connectUsers).where(eq(connectUsers.userId, theo));
  deps.oneConnect = stubGrant("cu_nora", { id: "nora-id", name: "Nora Vance", email: "nora@acme.com" });
  await req("GET", "/api/one/authorize");
  await req("GET", "/api/one/callback?code=c2&state=s");
  const me2 = await (await req("GET", "/api/v1/me")).json() as { signedIn: boolean; user: { id: string; name: string } | null };
  check("#1: this browser is now Nora", me2.signedIn && me2.user?.name === "Nora Vance" && me2.user.id !== theo, me2.user);
  const [theoAfter] = await db.select().from(connectUsers).where(eq(connectUsers.userId, theo));
  check("#1: Theo keeps his own grant", theoAfter?.reference === theoGrant?.reference && theoAfter?.connectUserId === "cu_seven", theoAfter);
  const theoSessions = await db.select().from(sessions).where(eq(sessions.userId, theo));
  check("#1: Theo's other session still points at Theo", theoSessions.some((r) => r.sid === sidKey("sid_theo_other_device_0001")), theoSessions.length);
  const [theoUser] = await db.select().from(users).where(eq(users.id, theo));
  check("#1: Theo's account was not renamed", theoUser?.name === "Theo Lund" && theoUser.oneUserId === "theo-id");

  // 9. whoami down on the HTTP callback: nothing is bound, sign-in reads as failed.
  whoamiStatus = 403;
  deps.oneConnect = stubGrant("cu_ghost", { id: "ghost-id", name: "Ghost", email: "ghost@acme.com" });
  const fresh = { cookie: "" };
  const req2 = async (method: string, path: string) => {
    const res = await fetch(`${base}${path}`, { method, redirect: "manual", headers: fresh.cookie ? { cookie: fresh.cookie } : {} });
    for (const c of res.headers.getSetCookie()) if (c.startsWith("search_sid=")) fresh.cookie = c.split(";")[0]!;
    return res;
  };
  await req2("GET", "/api/one/authorize");
  const cbFail = await req2("GET", "/api/one/callback?code=c3&state=s");
  whoamiStatus = 200;
  check("#1: an unknown identity redirects as failed", cbFail.headers.get("location") === "/?one_connect=error&one_connect_error=failed", cbFail.headers.get("location"));
  const me3 = await (await req2("GET", "/api/v1/me")).json() as { signedIn: boolean };
  check("#1: and that browser is not signed in", !me3.signedIn);
} catch (e) {
  failures++;
  console.log(`FAIL crashed: ${(e as Error).stack}`);
} finally {
  await server.stop();
  rmSync(home, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed, ${passed} passed` : `\nall ${passed} passed`);
process.exit(failures ? 1 : 0);

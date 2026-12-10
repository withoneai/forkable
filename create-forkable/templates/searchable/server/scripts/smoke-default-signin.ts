// Smoke test for Sign in with One on Searchable's own Connect app (SPEC D52), end to
// end over HTTP: a server started with nothing set up (default mode), the real broker
// code (connect-broker/src) on a local port, and a stub One. Authorize, One's redirect
// back, the code exchange through the broker, whoami, the account, its sources; a
// second device folding into the same account; the setup screen; a refresh; a dead
// grant signing the person out with one plain line; an own app winning, then going.
// Tokens and the secret must never show up in a log line or a page.
//
// No network, no Keychain, no real sign-in. Its own data folder and ports.
//
//   pnpm --filter @searchable/server smoke:default-signin

// Must stay the first import: fails the run if it touches the repo's Connect ask or .env.
import "@searchable/core/test-guard";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { dbSchema, newId } from "@searchable/core";
import { handle as brokerHandle } from "../../connect-broker/src/broker.js";
import { defaultOf, refreshAll } from "../src/default-connect.js";
import { issueAgentSignIn, PgOAuthProvider } from "../src/oauth.js";
import { sidKey } from "../src/session.js";
import { endSignInGeneration } from "../src/signin-generation.js";
import { startServer } from "../src/node.js";
import { onConnected } from "../src/connect.js";

const { connectTokens, connectUsers, sources } = dbSchema;
let failures = 0, passed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail !== undefined ? `  (${JSON.stringify(detail)})` : ""}`);
};
const written: string[] = [];
for (const stream of [process.stdout, process.stderr]) {
  const orig = stream.write.bind(stream);
  stream.write = ((chunk: unknown, ...rest: unknown[]) => { written.push(String(chunk)); return (orig as (...a: unknown[]) => boolean)(chunk, ...rest); }) as typeof stream.write;
}

const PORT = Number(process.env.SMOKE_PORT ?? 52397);
const PG = Number(process.env.SMOKE_PG_PORT ?? 55467);
const BASE = `http://localhost:${PORT}`;
const REDIRECT = `${BASE}/api/one/callback`;
const CLIENT_ID = "smoke-default-app";
const FAKE_SECRET = `only-the-broker-has-it-${randomBytes(4).toString("hex")}`;

const read = (req: http.IncomingMessage) => new Promise<string>((ok) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => ok(b)); });
function listen(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  const srv = http.createServer(handler);
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => {
    const { port } = srv.address() as { port: number };
    ok({ url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((done) => { srv.closeAllConnections(); srv.close(() => done()); }) });
  }));
}

// ---- stub One ------------------------------------------------------------------
const issued: string[] = [];
const live = new Set<string>();
const refreshable = new Set<string>();
let tokenAnswer: { status: number; body: unknown } | null = null;
const exchanges: string[] = [];
/** Who the next code exchange signs in as; each access token stays that person (audit 6.2 #1). */
interface Person { id: string; name: string; email: string; cu: string }
const DANA: Person = { id: "one-user-dana", name: "Dana Oyelaran", email: "dana@acme.com", cu: "cu_dana" };
let nextPerson: Person = DANA;
const personOf = new Map<string, Person>();
const one = await listen(async (req, res) => {
  const body = await read(req);
  const url = req.url ?? "";
  const send = (status: number, j: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(j)); };
  if (url === "/oauth/token") {
    if (req.headers.authorization !== `Basic ${Buffer.from(`${CLIENT_ID}:${FAKE_SECRET}`).toString("base64")}`) return send(401, { error: "invalid_client" });
    if (tokenAnswer) return send(tokenAnswer.status, tokenAnswer.body);
    const form = new URLSearchParams(body);
    exchanges.push(form.get("grant_type") ?? "");
    if (form.get("grant_type") === "refresh_token") {
      if (!refreshable.delete(form.get("refresh_token") ?? "")) return send(400, { error: "invalid_grant" });
    } else if (form.get("redirect_uri") !== REDIRECT) return send(400, { error: "invalid_request" });
    const at = `AT${randomBytes(12).toString("hex")}`, rt = `RT${randomBytes(12).toString("hex")}`;
    issued.push(at, rt); live.add(at); refreshable.add(rt);
    const prev = form.get("grant_type") === "refresh_token" ? personOf.get(form.get("refresh_token")!) : nextPerson;
    personOf.set(at, prev ?? DANA); personOf.set(rt, prev ?? DANA);
    return send(200, { access_token: at, refresh_token: rt, expires_in: 3600, token_type: "Bearer", connect_user_id: (prev ?? DANA).cu });
  }
  const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  if (!live.has(bearer)) { res.writeHead(401, { "Content-Type": "text/plain" }); return res.end("401 Unauthorized"); }
  if (url.startsWith("/v1/connections/reachable")) return send(200, { rows: [{ key: "live::gmail::default::abc", platform: "gmail", title: "dana@acme.com", access: { policy: "full" } }], pages: 1 });
  const who = personOf.get(bearer) ?? DANA;
  if (url.startsWith("/v1/users/whoami")) return send(200, { user: { id: who.id, name: who.name, email: who.email } });
  if (url.startsWith("/v1/users/me")) return send(200, { id: who.id, email: who.email, firstName: who.name.split(" ")[0], lastName: who.name.split(" ")[1] ?? "" });
  return send(404, {});
});
const broker = await listen(async (req, res) => {
  const body = await read(req);
  const r = await brokerHandle(new Request(`http://broker${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === "POST" ? body : undefined }),
    { ONE_CLIENT_ID: CLIENT_ID, ONE_CLIENT_SECRET: FAKE_SECRET, ONE_API_URL: one.url, ALLOWED_REDIRECT_URIS: REDIRECT }, fetch, { allowLocalOne: true });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(await r.text());
});

// ---- the server, with nothing set up ----------------------------------------------
const home = mkdtempSync(join(tmpdir(), "sx-dc-smoke-"));
const logs: string[] = [];
const server = await startServer({
  env: { HOME: home, PORT, PG_PORT: PG, SECRETS: "file", ENV_DIR: home, UI_URL: undefined, ONE_API_URL: one.url, ALLOW_LOCAL_ONE: true, CONNECT: "auto",
    DEFAULT_APP: { clientId: CLIENT_ID, brokerUrl: broker.url, redirectUri: REDIRECT } },
  serveUi: false, startScheduler: false, log: (l) => logs.push(l),
});
const { deps } = server;
const kicked: string[] = [];
deps.scheduler.kick = async (id) => { kicked.push(id); return null; };

/** One browser: its cookies, kept by name. */
function browser() {
  const jar = new Map<string, string>();
  const go = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (jar.size) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    const r = await fetch(path.startsWith("http") ? path : `${BASE}${path}`, { ...init, headers, redirect: "manual" });
    for (const c of r.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair!.indexOf("=");
      const name = pair!.slice(0, i), value = pair!.slice(i + 1);
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(c) || !value) jar.delete(name); else jar.set(name, value);
    }
    return r;
  };
  return { go, jar };
}
const me = async (b: ReturnType<typeof browser>) => (await (await b.go("/api/v1/me")).json()) as { signedIn: boolean; user: { id: string; name: string | null; email: string | null } | null; connect: { configured: boolean; signInUrl: string | null; mode?: string; notice?: string | null } };

/** Sign in from this browser: authorize, One's redirect back with a code, the callback. */
async function signIn(b: ReturnType<typeof browser>): Promise<Response> {
  const a = await b.go("/api/one/authorize");
  const to = new URL(a.headers.get("location") ?? "");
  return b.go(`/api/one/callback?code=code_${randomBytes(4).toString("hex")}&state=${to.searchParams.get("state")}`);
}

try {
  const health = await (await fetch(`${BASE}/api/health`)).json() as { connect?: { mode: string; signIn: boolean } };
  check("health: default mode, sign-in on, nothing set up", health.connect?.mode === "default" && health.connect.signIn === true, health.connect);

  const laptop = browser();
  const m0 = await me(laptop);
  check("me: sign-in offered on the default app", m0.connect.configured && m0.connect.signInUrl === "/api/one/authorize" && m0.connect.mode === "default" && !m0.signedIn, m0.connect);

  const a = await laptop.go("/api/one/authorize");
  const to = new URL(a.headers.get("location") ?? "http://x");
  check("authorize: 302 to One with the default app and the pinned callback", a.status === 302 && to.origin === one.url && to.searchParams.get("client_id") === CLIENT_ID && to.searchParams.get("redirect_uri") === REDIRECT);
  check("authorize: no ask narrowing (the app asks for everything)", !to.searchParams.has("permission_set"));
  const sidBefore = laptop.jar.get("search_sid");
  const cb = await laptop.go(`/api/one/callback?code=code_first&state=${to.searchParams.get("state")}`);
  const sidAfter = laptop.jar.get("search_sid");
  check("audit 2 H5: sign-in gives the browser a fresh session id", !!sidBefore && !!sidAfter && sidBefore !== sidAfter);
  check("callback: back to the app, connected", cb.status === 302 && /one_connect=success/.test(cb.headers.get("location") ?? ""), cb.headers.get("location"));
  const setPath = (a.headers.getSetCookie().find((h) => /^one_connect_tx/i.test(h) || /^__Host|tx/i.test(h.split("=")[0]!)) ?? "").match(/Path=([^;]+)/i)?.[1];
  const clear = cb.headers.getSetCookie().find((h) => /max-age=0|expires=thu, 01 jan 1970/i.test(h) && h.split("=")[0] !== "search_sid");
  check("audit 2 Low: the flow cookie is cleared at the path it was set on", !!setPath && !!clear && new RegExp(`Path=${setPath}(;|$)`, "i").test(clear), { setPath, clear: clear?.replace(/=[^;]*/, "=<v>") });
  check("callback: the code exchange went through the broker", exchanges.filter((g) => g === "authorization_code").length === 1);
  for (let i = 0; i < 50 && !kicked.length; i++) await new Promise((r) => setTimeout(r, 100));
  const m1 = await me(laptop);
  check("me: signed in as the One account (whoami)", m1.signedIn && m1.user?.name === "Dana Oyelaran" && m1.user.email === "dana@acme.com", m1.user);
  const dana = m1.user!.id;
  const stale = browser();
  stale.jar.set("search_sid", sidBefore!);
  check("audit 2 H5: the id the browser came with is not signed in", !(await me(stale)).signedIn);
  const made = await deps.db.select().from(sources).where(eq(sources.userId, dana));
  check("sources made from the grant's connections, first runs kicked", made.length > 0 && made.every((s) => s.platform === "gmail") && kicked.length > 0, made.map((s) => s.platform));
  const [tok] = await deps.db.select().from(connectTokens).where(eq(connectTokens.userId, dana));
  check("the pair is sealed on this computer", !!tok?.sealed && !issued.some((t) => tok.sealed!.includes(t)));

  // a second device folds into the same account (same cu_, One user id and email)
  const phone = browser();
  await signIn(phone);
  const m2 = await me(phone);
  check("second device: the same account", m2.signedIn && m2.user?.id === dana, { phone: m2.user?.id, dana });
  const pairs = await deps.db.select().from(connectTokens);
  check("second device: one pair for the account, none left on an orphan", pairs.filter((p) => p.sealed).length === 1 && pairs[0]?.userId === dana, pairs.map((p) => p.userId));
  check("first device still signed in", (await me(laptop)).signedIn);

  // audit 2, promotion: decided under the locks, from a usable stage, replacing both of the account's records
  {
    const dcP = defaultOf(deps.oneConnect)!;
    const stageNow = async (): Promise<string> => {
      const stg = newId("stg");
      const st = dcP.client.startAuthorization();
      const au = new URL(st.redirectUrl);
      await dcP.client.completeAuthorization({ userId: stg, url: `${REDIRECT}?code=c_${randomBytes(3).toString("hex")}&state=${au.searchParams.get("state")}`, getCookie: (n) => (n === st.cookie.name ? st.cookie.value : undefined) });
      return stg;
    };
    // a stage whose refresh outcome is unknown is never promoted
    const s1 = await stageNow();
    await deps.db.update(connectTokens).set({ refreshPendingAt: new Date() }).where(eq(connectTokens.userId, s1));
    const r1 = await onConnected(deps, s1, {});
    check("audit 2: a stage with a refresh of unknown outcome is refused", r1.refused === "stage_unusable", r1);
    check("audit 2: and dropped, nothing bound", !(await deps.db.select().from(connectTokens).where(eq(connectTokens.userId, s1)))[0]);
    // a stage that no longer opens (another key sealed it) is refused, never moved as nothing
    const s2 = await stageNow();
    await deps.db.update(connectTokens).set({ sealed: "v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }).where(eq(connectTokens.userId, s2));
    const r2 = await onConnected(deps, s2, {});
    check("audit 2: a stage that does not open is refused (whoami cannot run on it, or promotion refuses it)", !!r2.refused && !(await deps.db.select().from(connectUsers).where(eq(connectUsers.userId, s2)))[0], r2);
    const danaPairNow = (await deps.db.select().from(connectTokens).where(eq(connectTokens.userId, dana)))[0];
    check("audit 2: Dana's own pair is untouched by both refusals", !!danaPairNow?.sealed);
    // a CLI or MCP sign-in keeps the account's grant only when it is live on this app; a marker from
    // the other kind of app is replaced by the fresh pair
    await deps.db.update(connectUsers).set({ reference: "cu_from_own_app" }).where(eq(connectUsers.userId, dana));
    const s3 = await stageNow();
    const r3 = await onConnected(deps, s3, { oauth: true });
    const [mk3] = await deps.db.select().from(connectUsers).where(eq(connectUsers.userId, dana));
    const [pr3] = await deps.db.select().from(connectTokens).where(eq(connectTokens.userId, dana));
    check("audit 2: an OAuth sign-in over a marker of another app keeps the fresh grant", r3.userId === dana && mk3?.reference === "token" && !!pr3?.sealed && pr3.sealed !== danaPairNow!.sealed, { r3, ref: mk3?.reference });
    // a live grant is kept for a CLI or MCP sign-in (D41), and the stage goes
    const s4 = await stageNow();
    const before4 = (await deps.db.select().from(connectTokens).where(eq(connectTokens.userId, dana)))[0]!.sealed;
    await onConnected(deps, s4, { oauth: true });
    check("audit 2: a live grant is kept for a CLI or MCP sign-in, the stage dropped", (await deps.db.select().from(connectTokens).where(eq(connectTokens.userId, dana)))[0]!.sealed === before4 && !(await deps.db.select().from(connectUsers).where(eq(connectUsers.userId, s4)))[0]);
    // audit 4 item 1: the OAuth sign-in over another app's marker (s3) started a new generation, so the laptop's
    // session from before it no longer counts; the laptop signs in again
    check("audit 4: the laptop's session from before the app switch is signed out", !(await me(laptop)).signedIn);
    await signIn(laptop);
    check("still signed in on the laptop", (await me(laptop)).signedIn);
  }

  // audit 2, stable identity: two first sign-ins of one new person at once make one account
  {
    const dcI = defaultOf(deps.oneConnect)!;
    const ZOE: Person = { id: "one-user-zoe", name: "Zoe Park", email: "zoe@acme.com", cu: "cu_zoe" };
    // an older account on ANOTHER Connect app holds the same cu_ and no One user id: never merged into
    await deps.db.insert(dbSchema.users).values({ id: "usr_other_app_legacy" });
    await deps.db.insert(connectUsers).values({ userId: "usr_other_app_legacy", reference: "token", connectUserId: "cu_zoe", clientId: "another-app" });
    nextPerson = ZOE;
    const stage = async (): Promise<string> => {
      const stg = newId("stg");
      const st = dcI.client.startAuthorization();
      const au = new URL(st.redirectUrl);
      await dcI.client.completeAuthorization({ userId: stg, url: `${REDIRECT}?code=z_${randomBytes(3).toString("hex")}&state=${au.searchParams.get("state")}`, getCookie: (n) => (n === st.cookie.name ? st.cookie.value : undefined) });
      return stg;
    };
    const [z1, z2] = [await stage(), await stage()];
    nextPerson = DANA;
    const [ra, rb] = await Promise.all([onConnected(deps, z1, {}), onConnected(deps, z2, {})]);
    const zoes = await deps.db.select().from(dbSchema.users).where(eq(dbSchema.users.oneUserId, "one-user-zoe"));
    check("audit 2: two first sign-ins of one person at once make one account", ra.userId === rb.userId && zoes.length === 1, { a: ra.userId, b: rb.userId, n: zoes.length });
    check("audit 2: a cu_ from another Connect app never merges", ra.userId !== "usr_other_app_legacy");
    const [zm] = await deps.db.select().from(connectUsers).where(eq(connectUsers.userId, ra.userId));
    check("audit 2: the sign-in records its app", zm?.clientId === CLIENT_ID);
    const idx = await deps.db.$client.query("select 1 from pg_indexes where indexname = 'users_one_user_id_uq'");
    check("audit 2: one account per One user is a unique index", idx.rowCount === 1);
  }

  // the setup screen says which app
  const setup = await (await laptop.go("/api/v1/setup/connect")).json() as { mode?: string; signIn?: boolean; defaultApp?: { clientId: string } | null; configured: boolean };
  check("setup screen: default mode, sign-in on, the default app's public id", setup.mode === "default" && setup.signIn === true && setup.defaultApp?.clientId === CLIENT_ID && setup.configured === false, setup);

  // the scheduler's refresh pass
  const dc = defaultOf(deps.oneConnect)!;
  const p0 = (await dc.store.loadTokens(dana))!;
  await dc.store.saveTokens(dana, { ...p0, expiresAt: Date.now() + 5 * 60_000 });
  const r = await refreshAll(dc);
  check("refresh pass: a pair ending within 10 minutes is refreshed", r.refreshed === 1 && (await dc.store.loadTokens(dana))!.refreshToken !== p0.refreshToken, r);
  check("refresh pass: still signed in", (await me(laptop)).signedIn);

  // #7: a bearer for Dana (an AI app's MCP sign-in and an API token) works while her sign-in stands
  const mcpTok = (await issueAgentSignIn(deps, dana, { agentId: "claude-code", clientName: "Searchable for Claude Code", resource: `${BASE}/mcp` })).tokens.access_token;
  const apiTok = (await issueAgentSignIn(deps, dana, { agentId: "cursor", clientName: "Searchable for Cursor", resource: `${BASE}/api/v1` })).tokens.access_token;
  const mcpCall = (tok: string) => fetch(`${BASE}/mcp`, { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
  const apiCall = (tok: string) => fetch(`${BASE}/api/v1/me`, { headers: { authorization: `Bearer ${tok}` } });
  check("#7: Dana's MCP sign-in answers while her One sign-in stands", (await mcpCall(mcpTok)).status === 200);
  check("#7: Dana's API token answers too", (await apiCall(apiTok)).status === 200);

  // a dead grant: signed out with one plain line, nothing loops
  tokenAnswer = { status: 400, body: { error: "invalid_grant" } };
  const p1 = (await dc.store.loadTokens(dana))!;
  await dc.store.saveTokens(dana, { ...p1, expiresAt: Date.now() + 60_000 });
  const r2 = await refreshAll(dc);
  check("dead grant: the refresh pass signs the person out", r2.signedOut === 1, r2);
  const m3 = await me(laptop);
  check("dead grant: me says signed out, with one plain line", !m3.signedIn && /Sign in again/.test(m3.connect.notice ?? ""), m3.connect);
  const r3 = await refreshAll(dc);
  check("dead grant: the next pass leaves it alone (no loop)", r3.refreshed === 0 && r3.signedOut === 0 && r3.kept === 0, r3);
  check("#7: the MCP sign-in ends with it", (await mcpCall(mcpTok)).status === 401);
  check("#7: so does the API token", (await apiCall(apiTok)).status === 401);
  const live = await deps.db.select().from(dbSchema.oauthTokens).where(eq(dbSchema.oauthTokens.userId, dana));
  check("#7: every bearer family of Dana's is revoked", live.length > 0 && live.every((t) => t.revokedAt), live.map((t) => !!t.revokedAt));
  // #3: with Dana's grant gone her index is still hers: a sample session cannot export or delete it
  const visitor = browser();
  await visitor.go("/api/v1/sources/sample", { method: "POST" });
  const ex = await visitor.go("/api/v1/data/export");
  check("#3: the sample cannot export after the grant is gone", ex.status === 403, ex.status);
  const del = await visitor.go("/api/v1/data/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm: "delete everything" }) });
  check("#3: nor delete it", del.status === 403, del.status);
  tokenAnswer = null;
  await signIn(laptop);
  const m4 = await me(laptop);
  check("audit 3 High 6: the phone, signed in before One ended the grant, is signed out", !(await me(phone)).signedIn);
  check("signing in again brings the same account back, notice gone", m4.signedIn && m4.user?.id === dana && !m4.connect.notice, { id: m4.user?.id, notice: m4.connect.notice });

  // an own app wins without a restart, and the token sign-in no longer counts
  // audit 2: setup writes only from Searchable's own page, and only as JSON
  const ownApp = { ONE_CLIENT_ID: "own-app-id-123", ONE_CLIENT_SECRET: `one_secret_${"x".repeat(24)}`, ONE_CONNECT_KEY: `sk_live_${"y".repeat(24)}` };
  const otherPort = await laptop.go("/api/v1/setup/connect", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:5999" }, body: JSON.stringify(ownApp) });
  check("audit 2: a page on another localhost port cannot change the setup", otherPort.status === 403, otherPort.status);
  const noOrigin = await laptop.go("/api/v1/setup/connect", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ownApp) });
  check("audit 2: a write with no Origin is refused", noOrigin.status === 403, noOrigin.status);
  const asForm = await laptop.go("/api/v1/setup/connect", { method: "POST", headers: { "content-type": "text/plain", origin: BASE }, body: JSON.stringify(ownApp) });
  check("audit 2: a non-JSON write is refused", asForm.status === 415, asForm.status);
  check("audit 2: none of them changed the app", ((await (await fetch(`${BASE}/api/health`)).json()) as { connect?: { mode: string } }).connect?.mode === "default");
  const save = await laptop.go("/api/v1/setup/connect", { method: "POST", headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ ONE_CLIENT_ID: "own-app-id-123", ONE_CLIENT_SECRET: `one_secret_${"x".repeat(24)}`, ONE_CONNECT_KEY: `sk_live_${"y".repeat(24)}` }) });
  const own = await (await fetch(`${BASE}/api/health`)).json() as { connect?: { mode: string } };
  check("own app saved: health says own", save.ok && own.connect?.mode === "own", { status: save.status, mode: own.connect?.mode });
  const m5 = await me(laptop);
  check("own app: the default-app sign-in does not count, sign in again", !m5.signedIn && m5.connect.mode === "own", m5.connect);
  for (const n of ["ONE_CLIENT_ID", "ONE_CLIENT_SECRET", "ONE_CONNECT_KEY", "ONE_REDIRECT_URI"]) await laptop.go(`/api/v1/setup/connect/${n}`, { method: "DELETE", headers: { origin: BASE } });
  const back = await (await fetch(`${BASE}/api/health`)).json() as { connect?: { mode: string } };
  check("own app removed: back to default, signed in again", back.connect?.mode === "default" && (await me(laptop)).signedIn, back.connect);

  // audit 6.2 #1: someone else signs in on Dana's laptop. Dana's account and pair stay hers; only
  // this browser moves to the new person, on their own pair.
  // audit 3 High 6: the phone's session ended with the dead grant above; it signs in again like the laptop did
  await signIn(phone);
  const danaPair = (await deps.db.select().from(connectTokens).where(eq(connectTokens.userId, dana)))[0];
  nextPerson = { id: "one-user-omar", name: "Omar Quist", email: "omar@acme.com", cu: "cu_omar" };
  await signIn(laptop);
  nextPerson = DANA;
  const mo = await me(laptop);
  check("#1: the laptop is now Omar, a new account", mo.signedIn && mo.user?.name === "Omar Quist" && mo.user.id !== dana, mo.user);
  const danaPairAfter = (await deps.db.select().from(connectTokens).where(eq(connectTokens.userId, dana)))[0];
  check("#1: Dana's sealed pair is untouched", !!danaPair?.sealed && danaPairAfter?.sealed === danaPair.sealed);
  check("#1: Dana's phone is still Dana", (await me(phone)).user?.id === dana);
  const omarPair = (await deps.db.select().from(connectTokens).where(eq(connectTokens.userId, mo.user!.id)))[0];
  check("#1: Omar's grant is on Omar's account", omarPair?.connectUserId === "cu_omar");
  check("#1: no staged pair is left behind", (await deps.db.select().from(connectTokens)).every((r) => !r.userId.startsWith("stg_")), (await deps.db.select().from(connectTokens)).map((r) => r.userId));
  await signIn(laptop);
  check("#1: Dana signing back in on the laptop is Dana again", (await me(laptop)).user?.id === dana);

  // sign out of One on this computer
  // audit 2 H4: a CLI-style bearer (not an agent's) made before the disconnect
  const cli = await new PgOAuthProvider(deps).issue("cli_h4", dana, ["search:read"], `${BASE}/api/v1`, "fam_cli_h4");
  const asCli = () => fetch(`${BASE}/api/v1/me`, { headers: { authorization: `Bearer ${cli.access_token}` } });
  check("H4: the CLI bearer reads before the disconnect", (await asCli()).status === 200);
  // audit 2 (Medium, event streams): an open stream ends with the access that opened it
  process.env.SEARCHABLE_TEST_EVENTS_RECHECK_MS = "200";
  const ends = async (res: Response, ms: number): Promise<boolean> => {
    const reader = res.body!.getReader();
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const r = await Promise.race([reader.read(), new Promise<null>((ok) => setTimeout(() => ok(null), Math.max(1, deadline - Date.now())))]);
      if (r === null) break;
      if (r.done) return true;
    }
    await reader.cancel().catch(() => {});
    return false;
  };
  const cliStream = await fetch(`${BASE}/api/v1/events`, { headers: { authorization: `Bearer ${cli.access_token}` } });
  check("streams: a bearer opens the event stream", cliStream.status === 200);
  const cliStreamEnded = ends(cliStream, 3_000);
  const d = await laptop.go("/api/v1/connect/disconnect", { method: "POST" });
  check("streams: disconnect closes the bearer's open stream", await cliStreamEnded);
  check("disconnect: the pair is dropped", d.status === 204 && !(await deps.db.select().from(connectTokens).where(eq(connectTokens.userId, dana)))[0]);
  check("H4: disconnect ends every bearer of the account, not only agents'", (await asCli()).status === 401);
  await signIn(laptop);
  check("H4: Dana signs in again on the same account", (await me(laptop)).user?.id === dana);
  check("H4: signing in again does not revive the old bearer", (await asCli()).status === 401);
  // a bearer's stream closes when the bearer expires
  const short = await new PgOAuthProvider(deps).issue("cli_h4", dana, ["search:read"], `${BASE}/api/v1`, "fam_cli_short");
  await deps.db.update(dbSchema.oauthTokens).set({ expiresAt: new Date(Date.now() + 1_500) }).where(eq(dbSchema.oauthTokens.familyId, "fam_cli_short"));
  const shortStream = await fetch(`${BASE}/api/v1/events`, { headers: { authorization: `Bearer ${short.access_token}` } });
  check("streams: a short-lived bearer opens a stream", shortStream.status === 200);
  check("streams: it closes when the bearer expires", await ends(shortStream, 5_000));
  // a browser's stream closes when One ends the sign-in (a new generation)
  const cookieStream = await laptop.go("/api/v1/events");
  check("streams: the browser opens a stream", cookieStream.status === 200);
  const cookieEnded = ends(cookieStream, 3_000);
  await endSignInGeneration(deps.db, dana);
  check("streams: retirement closes the browser's open stream", await cookieEnded);

  // audit 3 High 6: other browser sessions of the account stop with a retirement and stay stopped after a new sign-in
  {
    const { retireAccount } = await import("../src/account-retire.js");
    nextPerson = DANA;
    const tablet = browser();
    await signIn(laptop);
    await signIn(tablet);
    check("High 6: two browsers signed in as Dana", (await me(laptop)).user?.id === dana && (await me(tablet)).user?.id === dana && (await me(tablet)).signedIn);
    await laptop.go("/api/v1/connect/disconnect", { method: "POST" });
    check("High 6: a disconnect on one browser ends the other browser's session too", !(await me(tablet)).signedIn);
    await signIn(laptop);
    check("High 6: signing in again on the first browser does not revive the other", (await me(laptop)).signedIn && !(await me(tablet)).signedIn);
    check("High 6: the other browser's search answers 401", (await tablet.go("/api/v1/sources")).status === 401);
    await retireAccount(deps.db, dana, { ended: true });
    check("High 6: One ending the sign-in ends the browser session", !(await me(laptop)).signedIn);
    check("High 6: and the person still gets the one-line notice", !!(await me(laptop)).connect.notice);
    const fresh = browser();
    await signIn(fresh);
    check("High 6: after a sign-in elsewhere, the retired browser stays signed out", (await me(fresh)).signedIn && !(await me(laptop)).signedIn);
  }

  // audit 4 item 1: an account whose last sign-in was on another Connect app (or mode) starts a new generation at promotion
  {
    nextPerson = DANA;
    const oldTab = browser();
    await signIn(oldTab);
    const acct = (await me(oldTab)).user!.id;
    const oldBearer = await new PgOAuthProvider(deps).issue("cli_switch", acct, ["search:read"], `${BASE}/api/v1`, "fam_switch");
    const asOld = () => fetch(`${BASE}/api/v1/me`, { headers: { authorization: `Bearer ${oldBearer.access_token}` } });
    check("audit 4: before the switch, the old browser and bearer work", (await me(oldTab)).signedIn && (await asOld()).status === 200);
    // the account's marker now names another app, as after a fork moved between the default app and its own
    await deps.db.update(connectUsers).set({ clientId: "another-connect-app" }).where(eq(connectUsers.userId, acct));
    check("audit 4: with the old app's marker, both are refused (High 5)", !(await me(oldTab)).signedIn && (await asOld()).status === 401);
    const newTab = browser();
    await signIn(newTab);
    check("audit 4: signing in on this app lands on the same account", (await me(newTab)).user?.id === acct && (await me(newTab)).signedIn);
    check("audit 4: the old app's browser session does not come back", !(await me(oldTab)).signedIn);
    check("audit 4: nor does the old app's bearer", (await asOld()).status === 401);
    // a second sign-in on the same app does not end the first one
    const third = browser();
    await signIn(third);
    check("audit 4: a sign-in on the same app keeps the other browser signed in", (await me(newTab)).signedIn && (await me(third)).signedIn);
    // audit 4 item 3: the stale browser can clear its own cookie, nothing account-wide
    const agent = await issueAgentSignIn(deps, acct, { agentId: "claude-code", clientName: "Searchable for Claude Code", resource: `${BASE}/api/v1` });
    const asAgent = () => fetch(`${BASE}/api/v1/me`, { headers: { authorization: `Bearer ${agent.tokens.access_token}` } });
    check("audit 4: the current agent sign-in works", (await asAgent()).status === 200);
    const so = await oldTab.go("/api/v1/signout", { method: "POST", headers: { origin: BASE } });
    check("audit 4: a stale browser's sign-out answers but ends no agent sign-in", so.status === 204 && (await asAgent()).status === 200);
    const staleSid = `sid_stale_${randomBytes(12).toString("hex")}`;
    await deps.db.insert(dbSchema.sessions).values({ sid: sidKey(staleSid), userId: acct, generation: 0 }).onConflictDoNothing();
    const staleTab = browser();
    staleTab.jar.set("search_sid", staleSid);
    const dc2 = await staleTab.go("/api/v1/connect/disconnect", { method: "POST", headers: { origin: BASE } });
    check("audit 4: a stale browser's Disconnect does not end the current sign-in", dc2.status === 204 && (await me(newTab)).signedIn && (await asAgent()).status === 200);
    check("audit 4: and it cleared only its own session", !(await deps.db.select().from(dbSchema.sessions).where(eq(dbSchema.sessions.sid, sidKey(staleSid))))[0]);
    const so2 = await newTab.go("/api/v1/signout", { method: "POST", headers: { origin: BASE } });
    check("audit 4: a current browser's sign-out still ends the agent sign-ins", so2.status === 204 && (await asAgent()).status === 401);
  }
} finally {
  await server.stop();
  await one.close();
  await broker.close();
  rmSync(home, { recursive: true, force: true });
}

const all = written.join("") + logs.join("\n");
check("no token and no secret in any log line or output", !issued.some((t) => all.includes(t)) && !all.includes(FAKE_SECRET));
console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);

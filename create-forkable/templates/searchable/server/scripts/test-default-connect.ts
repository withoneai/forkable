// Unit tests for Searchable's default Connect app (server/src/default-connect.ts,
// SPEC D52): the mode choice, sealing, the token store, refresh ahead and on a 401,
// a broker that is down, and a dead grant (invalid_grant) that signs the person out
// once and never loops. The real broker code (connect-broker/src) runs on a local
// port in front of a stub One. No network, no Keychain, no real sign-in.
//
//   pnpm --filter @searchable/server test:default-connect

// Must stay the first import: fails the run if it touches the repo's Connect ask or .env.
import "@searchable/core/test-guard";
import http from "node:http";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { OneConnectError } from "@withone/connect/server";
import { dbSchema, newId } from "@searchable/core";
import { handle as brokerHandle } from "../../connect-broker/src/broker.js";
import { applyStoredConnect, readConnectEnv, brokerError, connectModeOf, oneApiError, parseConnectChoice, PROD_BROKER as PROD, readDefaultApp, ROOT, type ServerEnv } from "../src/config.js";
import { createDefaultConnect, dropAbandonedStages, forgetDefaultPair, withUserLocks, SealKeyUnreadable, memoryKeys, rerouteStats, seal, sealKeysFor, unseal, referenceFitsMode, REFRESH_AHEAD_MS, TOKEN_REFERENCE } from "../src/default-connect.js";
import { startServer } from "../src/node.js";
import { PgOAuthProvider, TokenProblem } from "../src/oauth.js";
import { endSignInGeneration, signInGeneration } from "../src/signin-generation.js";
import type { ConnectStore, SecurityRunner } from "../src/connect-store.js";

const { connectTokens, connectUsers, users, oauthCodes, oauthTokens } = dbSchema;
let failures = 0, passed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail !== undefined ? `  (${JSON.stringify(detail)})` : ""}`);
};
const throws = (fn: () => unknown): boolean => { try { fn(); return false; } catch { return true; } };

// every line this process writes, to look for tokens in at the end
const written: string[] = [];
for (const stream of [process.stdout, process.stderr]) {
  const orig = stream.write.bind(stream);
  stream.write = ((chunk: unknown, ...rest: unknown[]) => { written.push(String(chunk)); return (orig as (...a: unknown[]) => boolean)(chunk, ...rest); }) as typeof stream.write;
}

// ---- 1. mode choice ------------------------------------------------------------
check("SEARCHABLE_CONNECT unset is auto", parseConnectChoice(undefined) === "auto");
check("SEARCHABLE_CONNECT empty is auto", parseConnectChoice("  ") === "auto");
check("SEARCHABLE_CONNECT default is read as an explicit pin", parseConnectChoice("default") === "default");
check("SEARCHABLE_CONNECT own, OFF read in any case", parseConnectChoice("own") === "own" && parseConnectChoice("OFF") === "off");
check("SEARCHABLE_CONNECT junk refuses to start", throws(() => parseConnectChoice("yes")));
const full = { ONE_CLIENT_ID: "id", ONE_CLIENT_SECRET: "s", ONE_CONNECT_KEY: "k", ONE_REDIRECT_URI: "http://localhost:52289/api/one/callback" };
check("mode: nothing set is default", connectModeOf({ CONNECT: "auto" }) === "default");
check("mode: a half own app (ids from pnpm connect, no secrets) stays default", connectModeOf({ CONNECT: "auto", ONE_CLIENT_ID: "id", ONE_REDIRECT_URI: "x" }) === "default");
check("mode: unset, a complete own app wins", connectModeOf({ CONNECT: "auto", ...full }) === "own");
check("#5: explicit default is default even with a complete own app", connectModeOf({ CONNECT: "default", ...full }) === "default");
check("mode: own asked for, even unfinished", connectModeOf({ CONNECT: "own" }) === "own");
check("mode: off wins over a complete own app", connectModeOf({ CONNECT: "off", ...full }) === "off");
check("mode: pod wins", connectModeOf({ CONNECT: "default", POD: true }) === "pod");
{
  // #5: with SEARCHABLE_CONNECT=default the store is never read and no own value reaches the process
  let read = 0;
  const store = { values: async () => { read++; return { ...full, ONE_PERMISSION_SET: "ps" }; } } as unknown as ConnectStore;
  const e = { CONNECT: "default", PORT: 52289, ROOT, ...full } as unknown as ServerEnv;
  const r = await applyStoredConnect(e, store, { ONE_CLIENT_ID: "id" });
  check("#5: explicit default never reads the own-app store", read === 0 && r.source === null);
  check("#5: explicit default clears every own value from the env", !e.ONE_CLIENT_ID && !e.ONE_CLIENT_SECRET && !e.ONE_CONNECT_KEY && !e.ONE_REDIRECT_URI);
  const a = { CONNECT: "auto", PORT: 52289, ROOT } as unknown as ServerEnv;
  await applyStoredConnect(a, store, {});
  check("#5: unset still reads the store and a complete own app wins", read === 1 && connectModeOf(a) === "own");
}
check("rows: a token row fits default only", referenceFitsMode(TOKEN_REFERENCE, "default") && !referenceFitsMode(TOKEN_REFERENCE, "own"));
check("rows: a cu_ row fits own and pod, not default or off", referenceFitsMode("cu_x", "own") && referenceFitsMode("cu_x", "pod") && !referenceFitsMode("cu_x", "default") && !referenceFitsMode("cu_x", "off"));

const repoApp = readDefaultApp(ROOT, 52289, {});
check("the repo carries Searchable's app (connect-broker/public.json)", repoApp?.clientId === "ab57b3bfa50b62778cc74af43253145db88bc0e1" && repoApp.brokerUrl === "https://searchable.one.new", repoApp);
check("its redirect is this computer's pinned callback", repoApp?.redirectUri === "http://localhost:52289/api/one/callback");
const fakeRoot = mkdtempSync(join(tmpdir(), "sx-dc-root-"));
check("no public.json and no env: no default app", readDefaultApp(fakeRoot, 52289, {}) === null);
mkdirSync(join(fakeRoot, "connect-broker"));
writeFileSync(join(fakeRoot, "connect-broker", "public.json"), JSON.stringify({ clientId: "file-id", brokerUrl: "https://searchable.one.new/" }));
check("public.json read, trailing slash dropped", JSON.stringify(readDefaultApp(fakeRoot, 52300, {})) === JSON.stringify({ clientId: "file-id", brokerUrl: "https://searchable.one.new", redirectUri: "http://localhost:52300/api/one/callback" }));
check("the client id may be overridden", readDefaultApp(fakeRoot, 52289, { SEARCHABLE_CONNECT_CLIENT_ID: "env-id" })?.clientId === "env-id");
check("audit 2: SEARCHABLE_CONNECT_BROKER no longer moves the broker", readDefaultApp(fakeRoot, 52289, { SEARCHABLE_CONNECT_BROKER: "http://127.0.0.1:9999" })?.brokerUrl === "https://searchable.one.new");
writeFileSync(join(fakeRoot, "connect-broker", "public.json"), JSON.stringify({ clientId: "file-id", brokerUrl: "https://elsewhere.example" }));
check("audit 2 Low: reading a damaged public.json never throws (checked only in default mode)", !throws(() => readDefaultApp(fakeRoot, 52289, {})));
check("#2: another broker is refused when the default app is built", brokerError("https://elsewhere.example") !== null && brokerError("https://other.example") !== null);
check("audit 2: a broker on this computer only by test construction", brokerError("http://127.0.0.1:9999") !== null && brokerError("http://127.0.0.1:9999", true) === null);
check("a broker with a path or credentials is refused even for tests", brokerError("http://127.0.0.1:9/x", true) !== null && brokerError("http://u:p@127.0.0.1:9", true) !== null);
check("#2: One's address is pinned in default mode", oneApiError(undefined) === null && oneApiError("https://api.withone.ai/") === null && oneApiError("http://127.0.0.1:4000") !== null
  && oneApiError("http://127.0.0.1:4000", true) === null && oneApiError("https://evil.example", true) !== null && oneApiError("http://api.withone.ai", true) !== null);
check("audit 2: a local One through runtime settings refuses to start", throws(() => createDefaultConnect({ HOME: "/tmp/x", SECRETS: "file", ONE_API_URL: "http://127.0.0.1:9" }, { clientId: "c", brokerUrl: PROD, redirectUri: "http://localhost:52289/api/one/callback" }, null as never, { keys: memoryKeys() })));
check("#2: the default client refuses to start on another One address", throws(() => createDefaultConnect({ HOME: "/tmp/x", SECRETS: "file", ONE_API_URL: "https://evil.example" }, { clientId: "c", brokerUrl: PROD, redirectUri: "http://localhost:52289/api/one/callback" }, null as never, { keys: memoryKeys() })));
rmSync(fakeRoot, { recursive: true, force: true });

// ---- 1a. env files give public ids only (audit 2 Low) -------------------------------
{
  const dir = mkdtempSync(join(tmpdir(), "sx-dc-env-"));
  writeFileSync(join(dir, ".env"), "ONE_CLIENT_ID=pub-id\nONE_CLIENT_SECRET=one_secret_should_never_be_read_123\nONE_CONNECT_KEY=sk_live_should_never_be_read_1234\n");
  const got = readConnectEnv(dir, { ONE_CONNECT_KEY: "sk_live_from_shell_never_read_1234" });
  check("audit 2 Low: env files and the shell give public ids only", got.ONE_CLIENT_ID === "pub-id" && !got.ONE_CLIENT_SECRET && !got.ONE_CONNECT_KEY, Object.keys(got));
  let read = 0;
  const store = { values: async () => { read++; return {}; } } as unknown as ConnectStore;
  const e = { CONNECT: "off", PORT: 52289, ROOT: dir, ENV_DIR: dir } as unknown as ServerEnv;
  await applyStoredConnect(e, store);
  check("audit 2 Low: a pinned mode resolves nothing, not even the env files", read === 0 && !e.ONE_CLIENT_ID);
  rmSync(dir, { recursive: true, force: true });
}

// ---- 1b. the Docker image never carries secrets (audit 6.2 #11) ----------------------
{
  const ignore = readFileSync(join(ROOT, ".dockerignore"), "utf8").split("\n").map((l) => l.trim());
  for (const line of ["**/.env", "**/.env.*", "**/.dev.vars*", "**/.wrangler", "connect-broker/*", "!connect-broker/public.json"]) {
    check(`.dockerignore keeps out ${line.replace(/^!/, "all but ")}`, ignore.includes(line));
  }
}

// ---- 2. sealing ------------------------------------------------------------------
const key = randomBytes(32);
const pair = { accessToken: `AT${randomBytes(8).toString("hex")}`, refreshToken: `RT${randomBytes(8).toString("hex")}`, expiresAt: Date.now() + 3_600_000 };
const sealed = seal(key, "usr_a", pair);
check("sealed text holds neither token", !sealed.includes(pair.accessToken) && !sealed.includes(pair.refreshToken) && !Buffer.from(sealed.slice(3), "base64").toString("latin1").includes(pair.accessToken));
check("unseal round trip", JSON.stringify(unseal(key, "usr_a", sealed)) === JSON.stringify(pair));
check("another user's id does not open it", unseal(key, "usr_b", sealed) === null);
check("another key does not open it", unseal(randomBytes(32), "usr_a", sealed) === null);
const flipped = Buffer.from(sealed.slice(3), "base64"); flipped[flipped.length - 1] ^= 1;
check("a changed byte does not open it", unseal(key, "usr_a", `v1.${flipped.toString("base64")}`) === null);
check("two seals of one pair differ (fresh iv)", seal(key, "usr_a", pair) !== sealed);
const keyHome = mkdtempSync(join(tmpdir(), "sx-dc-keys-"));
const k1 = sealKeysFor(keyHome, "file");
check("file key: none before the first sign-in", (await k1.get()) === null);
const made = await k1.getOrCreate();
check("file key: made once, 32 bytes, mode 0600", made?.length === 32 && (statSync(join(keyHome, "connect-seal.key")).mode & 0o777) === 0o600);
check("file key: a second process reads the same key", (await sealKeysFor(keyHome, "file").get())?.equals(made!) === true);
check("file key: the file holds no token", !readFileSync(join(keyHome, "connect-seal.key"), "utf8").includes("AT"));
rmSync(keyHome, { recursive: true, force: true });

// #8: two first sign-ins at once get the same key; unreadable is never "missing"
{
  const vault = new Map<string, string>();
  let broken = false;
  const fake: SecurityRunner = async (args, stdin) => {
    await new Promise((r) => setTimeout(r, Math.random() * 15));
    if (broken) return { code: 51, stdout: "" };
    if (args[0] === "find-generic-password") {
      const k = `${args[2]}|${args[4]}`;
      return vault.has(k) ? { code: 0, stdout: `${vault.get(k)}\n` } : { code: 44, stdout: "" };
    }
    const m = /-s "([^"]+)" -a "([^"]+)".* -w "([^"]+)"/.exec(stdin ?? "");
    if (!m) return { code: 1, stdout: "" };
    const k = `${m[1]}|${m[2]}`;
    if (vault.has(k) && !/ -U /.test(stdin ?? "")) return { code: 0, stdout: "" };   // security -i says nothing on a duplicate
    vault.set(k, m[3]!);
    return { code: 0, stdout: "" };
  };
  const h = mkdtempSync(join(tmpdir(), "sx-dc-race-"));
  const ks = await Promise.all(Array.from({ length: 6 }, () => sealKeysFor(h, "keychain", fake).getOrCreate()));
  check("#8: six first sign-ins at once (Keychain) end on one key", ks.every((k) => k && k.equals(ks[0]!)));
  check("#8: the Keychain key is never overwritten", (await sealKeysFor(h, "keychain", fake).get())?.equals(ks[0]!) === true);
  const fs = await Promise.all(Array.from({ length: 6 }, () => sealKeysFor(join(h, "f"), "file").getOrCreate()));
  check("#8: six first sign-ins at once (file) end on one key", fs.every((k) => k && k.equals(fs[0]!)));
  broken = true;
  const nk = sealKeysFor(join(h, "k2"), "keychain", fake);
  let threw = false;
  try { await nk.getOrCreate(); } catch (e) { threw = e instanceof SealKeyUnreadable; }
  check("#8: an unreadable Keychain is not missing: no fallback key is made", threw && !existsSync(join(h, "k2", "connect-seal.key")));
  broken = false;
  mkdirSync(join(h, "g"), { recursive: true });
  writeFileSync(join(h, "g", "connect-seal.key"), "not a key\n");
  let t2 = false;
  try { await sealKeysFor(join(h, "g"), "file").getOrCreate(); } catch (e) { t2 = e instanceof SealKeyUnreadable; }
  check("#8: a damaged key file is unreadable and is never replaced", t2 && readFileSync(join(h, "g", "connect-seal.key"), "utf8") === "not a key\n");
  rmSync(h, { recursive: true, force: true });
}

// ---- 3. a stub One, the real broker, a real database ------------------------------
const CLIENT_ID = "test-default-app";
const FAKE_SECRET = `only-the-broker-has-it-${randomBytes(4).toString("hex")}`;
const PORT = Number(process.env.SMOKE_PORT ?? 52396);
const read = (req: http.IncomingMessage) => new Promise<string>((ok) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => ok(b)); });
function listen(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  const srv = http.createServer(handler);
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => {
    const { port } = srv.address() as { port: number };
    ok({ url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((done) => { srv.closeAllConnections(); srv.close(() => done()); }) });
  }));
}

const issued: string[] = [];
const live = new Set<string>();
const refreshTokens = new Set<string>();
let tokenAnswer: { status: number; body: unknown; raw?: string } | null = null;
let tokenPosts = 0;
let sawSecret = true;
const one = await listen(async (req, res) => {
  const body = await read(req);
  const url = req.url ?? "";
  const send = (status: number, j: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(j)); };
  if (url === "/oauth/token") {
    tokenPosts++;
    if (req.headers.authorization !== `Basic ${Buffer.from(`${CLIENT_ID}:${FAKE_SECRET}`).toString("base64")}`) { sawSecret = false; return send(401, { error: "invalid_client" }); }
    if (tokenAnswer?.raw !== undefined) { res.writeHead(tokenAnswer.status, { "Content-Type": "text/html" }); return res.end(tokenAnswer.raw); }
    if (tokenAnswer) return send(tokenAnswer.status, tokenAnswer.body);
    const form = new URLSearchParams(body);
    if (form.get("grant_type") === "refresh_token") {
      if (!refreshTokens.has(form.get("refresh_token") ?? "")) return send(400, { error: "invalid_grant" });
      refreshTokens.delete(form.get("refresh_token")!);   // rotated
    }
    const at = `AT${randomBytes(12).toString("hex")}`, rt = `RT${randomBytes(12).toString("hex")}`;
    issued.push(at, rt); live.add(at); refreshTokens.add(rt);
    return send(200, { access_token: at, refresh_token: rt, expires_in: 3600, token_type: "Bearer", connect_user_id: "cu_test1" });
  }
  const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  if (!live.has(bearer)) { res.writeHead(401, { "Content-Type": "text/plain" }); return res.end("401 Unauthorized"); }
  if (url.startsWith("/v1/connections/reachable")) return send(200, { rows: [{ key: "live::gmail::default::abc", platform: "gmail", title: "dana@acme.com", access: { policy: "full" } }], pages: 1 });
  if (url.startsWith("/v1/users/whoami")) return send(200, { user: { id: "one-user-1", name: "Dana Oyelaran", email: "dana@acme.com" } });
  return send(404, {});
});
let brokerDown = false;
const broker = await listen(async (req, res) => {
  // the real broker's own pre-dispatch refusal says so in X-Searchable-Broker: refused
  if (brokerDown) { res.writeHead(503, { "Content-Type": "application/json", "X-Searchable-Broker": "refused" }); return res.end(JSON.stringify({ error: "temporarily_unavailable" })); }
  const body = await read(req);
  const r = await brokerHandle(new Request(`http://broker${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === "POST" ? body : undefined }),
    { ONE_CLIENT_ID: CLIENT_ID, ONE_CLIENT_SECRET: FAKE_SECRET, ONE_API_URL: one.url, ALLOWED_REDIRECT_URIS: `http://localhost:${PORT}/api/one/callback` }, fetch, { allowLocalOne: true });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(await r.text());
});

const home = mkdtempSync(join(tmpdir(), "sx-dc-unit-"));
const server = await startServer({ env: { HOME: home, PORT, PG_PORT: Number(process.env.SMOKE_PG_PORT ?? 55466), SECRETS: "file", ENV_DIR: home, UI_URL: undefined, CONNECT: "off" }, serveUi: false, startScheduler: false, log: () => {} });
const db = server.deps.db;
{
  // #5: a pinned server (here off) refuses own-app writes on the setup screen and says it is pinned
  const base = `http://localhost:${PORT}`;
  const first = await fetch(`${base}/api/v1/me`);
  const cookie = first.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const status = await (await fetch(`${base}/api/v1/setup/connect`, { headers: { cookie } })).json() as { pinned?: boolean };
  const save = await fetch(`${base}/api/v1/setup/connect`, { method: "POST", headers: { cookie, "content-type": "application/json", origin: base }, body: JSON.stringify({ ONE_CLIENT_ID: "own-app-id-123" }) });
  check("#5: the setup screen says the app is pinned", status.pinned === true, status);
  check("#5: own-app writes answer 409 while pinned", save.status === 409, save.status);
}
const logs: string[] = [];
const env = { HOME: home, SECRETS: "file", ONE_API_URL: one.url, ALLOW_LOCAL_ONE: true } as Pick<ServerEnv, "HOME" | "SECRETS" | "ONE_API_URL" | "ALLOW_LOCAL_ONE">;
const dc = createDefaultConnect(env, { clientId: CLIENT_ID, brokerUrl: broker.url, redirectUri: `http://localhost:${PORT}/api/one/callback` }, db, { keys: memoryKeys(), log: (l) => logs.push(l) });
const client = dc.client;
const nineLike = "usr_lock_peer";

try {
  // sign in: authorize, One's redirect back, code exchange through the broker
  const userId = newId("usr");
  await db.insert(users).values({ id: userId });
  const start = client.startAuthorization();
  const auth = new URL(start.redirectUrl);
  check("authorize goes to One with the default app's client id", auth.origin === one.url && auth.searchParams.get("client_id") === CLIENT_ID);
  const before = rerouteStats.rerouted;
  const done = await client.completeAuthorization({
    userId, url: `http://localhost:${PORT}/api/one/callback?code=c0de&state=${auth.searchParams.get("state")}`,
    getCookie: (n) => (n === start.cookie.name ? start.cookie.value : undefined),
  });
  check("the code exchange finished", done.outcome === "connected", done);
  check("it went through the broker, which added the secret", rerouteStats.rerouted === before + 1 && sawSecret);
  const [row] = await db.select().from(connectTokens).where(eq(connectTokens.userId, userId));
  check("one sealed row, no token in it", !!row?.sealed && !issued.some((t) => row.sealed!.includes(t)));
  check("One's cu_ id is kept beside it", row?.connectUserId === "cu_test1");
  const [cuRow] = await db.select().from(connectUsers).where(eq(connectUsers.userId, userId));
  check("connect_users says token mode, with the cu_ id", cuRow?.reference === TOKEN_REFERENCE && cuRow.connectUserId === "cu_test1");

  // a call on the grant: straight to One on the person's access token
  const r1 = await client.fetch(userId, "/users/whoami");
  check("a call goes straight to One with the access token", r1.ok && rerouteStats.rerouted === before + 1);
  check("listConnections on the token", (await client.listConnections(userId)).length === 1);

  // audit 2, promotion: move never succeeds as nothing
  {
    const stg = newId("stg");
    const st = client.startAuthorization();
    const au = new URL(st.redirectUrl);
    await client.completeAuthorization({ userId: stg, url: `http://localhost:${PORT}/api/one/callback?code=cmv&state=${au.searchParams.get("state")}`, getCookie: (n) => (n === st.cookie.name ? st.cookie.value : undefined) });
    await db.update(connectTokens).set({ sealed: "v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }).where(eq(connectTokens.userId, stg));
    let threw = false;
    try { await dc.store.move(stg, newId("usr")); } catch { threw = true; }
    check("audit 2: move of a stage that does not open throws", threw);
    check("audit 2: usable() says no for it", !(await dc.store.usable(stg)));
    await dropAbandonedStages(db, Date.now() + 16 * 60_000);
  }

  // audit 2 H2: a staged sign-in is invisible to every signed-in check until promotion, and expires
  {
    const stg = newId("stg");
    const st = client.startAuthorization();
    const au = new URL(st.redirectUrl);
    await client.completeAuthorization({ userId: stg, url: `http://localhost:${PORT}/api/one/callback?code=cstg&state=${au.searchParams.get("state")}`, getCookie: (n) => (n === st.cookie.name ? st.cookie.value : undefined) });
    const [mk] = await db.select().from(connectUsers).where(eq(connectUsers.userId, stg));
    check("audit 2 H2: a staged sign-in is marked staged", mk?.reference === "staged");
    check("audit 2 H2: no mode treats it as signed in", !referenceFitsMode(mk!.reference, "default") && !referenceFitsMode(mk!.reference, "own") && !referenceFitsMode("staged:cu_x", "own"));
    check("audit 2 H2: the refresh pass leaves it alone", !(await dc.store.users()).includes(stg));
    check("audit 2 H2: its pair still answers whoami before promotion", (await client.fetch(stg, "/users/whoami")).ok);
    check("audit 2 H2: a fresh stage is kept", (await dropAbandonedStages(db)) === 0);
    check("audit 2 H2: an abandoned stage expires with its pair", (await dropAbandonedStages(db, Date.now() + 16 * 60_000)) >= 1
      && !(await db.select().from(connectUsers).where(eq(connectUsers.userId, stg)))[0] && !(await db.select().from(connectTokens).where(eq(connectTokens.userId, stg)))[0]);
  }


  // refresh ahead: the pair ends within 10 minutes
  const t0 = (await dc.store.loadTokens(userId))!;
  await dc.store.saveTokens(userId, { ...t0, expiresAt: Date.now() + REFRESH_AHEAD_MS - 60_000 });
  check("ensureFresh refreshes a pair that ends within 10 minutes", (await dc.ensureFresh(userId)) === "refreshed");
  const t1 = (await dc.store.loadTokens(userId))!;
  check("the pair rotated", t1.refreshToken !== t0.refreshToken && t1.accessToken !== t0.accessToken);
  check("a fresh pair is left alone", (await dc.ensureFresh(userId)) === "fresh");

  // a 401 from One: refreshed once and sent again
  live.delete(t1.accessToken);
  const r2 = await client.fetch(userId, "/users/whoami");
  const t2 = (await dc.store.loadTokens(userId))!;
  check("a refused access token is refreshed once and the call goes through", r2.ok && t2.accessToken !== t1.accessToken);

  // the broker is down: the pair is kept and the access token still works
  brokerDown = true;
  await dc.store.saveTokens(userId, { ...t2, expiresAt: Date.now() + 5 * 60_000 });
  check("broker down: refresh put off, sign-in kept", (await dc.ensureFresh(userId)) === "kept");
  check("broker down: the call still runs on the live token", (await client.fetch(userId, "/users/whoami")).ok);
  check("broker down: still signed in", !!(await db.select().from(connectUsers).where(eq(connectUsers.userId, userId)))[0]);
  brokerDown = false;

  // the merge moves the pair (sealed again under the account it joins)
  const other = newId("usr");
  await db.insert(users).values({ id: other });
  await dc.store.move(userId, other);
  check("merge: the pair moved to the account it joins", (await dc.store.loadTokens(userId)) === null && (await dc.store.loadTokens(other))?.refreshToken === t2.refreshToken);
  check("merge: connect_users moved too", !(await db.select().from(connectUsers).where(eq(connectUsers.userId, userId)))[0] && !!(await db.select().from(connectUsers).where(eq(connectUsers.userId, other)))[0]);

  // #9: a refresh whose answer was lost is never sent again; the person signs in again
  {
    const nine = newId("usr");
    await db.insert(users).values({ id: nine });
    const st = client.startAuthorization();
    const au = new URL(st.redirectUrl);
    await client.completeAuthorization({ userId: nine, url: `http://localhost:${PORT}/api/one/callback?code=c9&state=${au.searchParams.get("state")}`, getCookie: (n) => (n === st.cookie.name ? st.cookie.value : undefined) });
    const p0 = (await dc.store.loadTokens(nine))!;
    // a definitive refusal (400 that is not invalid_grant): nothing spent, the next refresh is sent
    tokenAnswer = { status: 400, body: { error: "invalid_request" } };
    await db.update(connectTokens).set({ expiresAt: new Date(Date.now() + 60_000) }).where(eq(connectTokens.userId, nine));
    await dc.store.saveTokens(nine, { ...p0, expiresAt: Date.now() + 60_000 });
    const posts0 = tokenPosts;
    check("#9: a refused refresh keeps the sign-in", (await dc.ensureFresh(nine)) === "kept" && tokenPosts === posts0 + 1);
    check("#9: a refused refresh is not marked unknown", !(await db.select().from(connectTokens).where(eq(connectTokens.userId, nine)))[0]?.refreshPendingAt);
    // audit 2: a 503 from One itself (passed back by the broker after dispatch) is an unknown outcome too
    tokenAnswer = { status: 503, body: { error: "temporarily_unavailable" } };
    check("audit 2: One's own 503 keeps the pair for now", (await dc.ensureFresh(nine)) === "kept");
    check("audit 2: and keeps the refresh marked unknown (only the broker's own refusals clear it)", !!(await db.select().from(connectTokens).where(eq(connectTokens.userId, nine)))[0]?.refreshPendingAt);
    await db.update(connectTokens).set({ refreshPendingAt: null }).where(eq(connectTokens.userId, nine));
    // audit 3 Medium 2: only One's definitive OAuth error clears the mark; ambiguous 4xx answers keep it
    const pendingNow = async () => !!(await db.select().from(connectTokens).where(eq(connectTokens.userId, nine)))[0]?.refreshPendingAt;
    for (const [what, answer] of [
      ["a 408 with an OAuth-shaped body", { status: 408, body: { error: "invalid_request" } }],
      ["a 429", { status: 429, body: { error: "temporarily_unavailable" } }],
      ["a gateway's HTML 400", { status: 400, body: null, raw: "<html>Bad Gateway Request</html>" }],
      ["a 400 whose error is not an OAuth error", { status: 400, body: { error: "something_else" } }],
      ["a 403", { status: 403, body: { error: "access_denied" } }],
    ] as const) {
      tokenAnswer = answer as typeof tokenAnswer;
      const r = await dc.ensureFresh(nine);
      check(`Medium 2: ${what} keeps the pair and the refresh marked unknown`, r === "kept" && (await pendingNow()), { r });
      await db.update(connectTokens).set({ refreshPendingAt: null }).where(eq(connectTokens.userId, nine));
    }
    // audit 4: transient OAuth errors keep the mark at 400 and 401 too
    for (const [status, error] of [[400, "server_error"], [401, "temporarily_unavailable"], [400, "temporarily_unavailable"], [401, "server_error"]] as const) {
      tokenAnswer = { status, body: { error } };
      const r = await dc.ensureFresh(nine);
      check(`audit 4: ${status} ${error} keeps the refresh marked unknown`, r === "kept" && (await pendingNow()), { r });
      await db.update(connectTokens).set({ refreshPendingAt: null }).where(eq(connectTokens.userId, nine));
    }
    {
      const { definitiveRefusal } = await import("../src/default-connect.js");
      const labeled = (error: string) => new Response(JSON.stringify({ error }), { status: 400, headers: { "X-Searchable-Broker": "upstream", "X-Searchable-One-Answer": "oauth-error" } });
      check("audit 4: the fork re-checks the error even when a broker labels it definitive", !(await definitiveRefusal(labeled("server_error"))) && !(await definitiveRefusal(labeled("temporarily_unavailable"))) && (await definitiveRefusal(labeled("invalid_grant"))));
    }
    tokenAnswer = { status: 401, body: { error: "invalid_client" } };
    await dc.ensureFresh(nine);
    check("Medium 2: One's definitive OAuth error (401 invalid_client) clears the mark", !(await pendingNow()));
    // an unknown outcome (a 502: One may have rotated it): marked
    tokenAnswer = { status: 502, body: { error: "server_error" } };
    check("#9: a refresh with no clear answer keeps the pair for now", (await dc.ensureFresh(nine)) === "kept" && tokenPosts === posts0 + 13);
    check("#9: and marks the refresh unknown", !!(await db.select().from(connectTokens).where(eq(connectTokens.userId, nine)))[0]?.refreshPendingAt);
    tokenAnswer = null;
    const posts1 = tokenPosts;
    check("#9: the spent token is never sent again; the person signs in again", (await dc.ensureFresh(nine)) === "signed_out" && tokenPosts === posts1);
    check("#9: signed out with the plain line", !(await db.select().from(connectUsers).where(eq(connectUsers.userId, nine)))[0] && !!(await dc.store.ended(nine)));
  }

  // #6: a refresh never revives a sign-in or lands on another app's pair
  {
    const six = newId("usr");
    await db.insert(users).values({ id: six });
    const st = client.startAuthorization();
    const au = new URL(st.redirectUrl);
    await client.completeAuthorization({ userId: six, url: `http://localhost:${PORT}/api/one/callback?code=c6&state=${au.searchParams.get("state")}`, getCookie: (n) => (n === st.cookie.name ? st.cookie.value : undefined) });
    const [row6] = await db.select().from(connectTokens).where(eq(connectTokens.userId, six));
    check("#6: a sign-in records the app its pair belongs to", row6?.clientId === CLIENT_ID);
    check("#6: pair and marker were written together", !!row6?.sealed && !!(await db.select().from(connectUsers).where(eq(connectUsers.userId, six)))[0]);
    // the person signed in on an own app meanwhile: the marker is a cu_ reference now
    await db.update(connectUsers).set({ reference: "cu_own" }).where(eq(connectUsers.userId, six));
    check("#6: the refresh pass leaves a person signed in elsewhere alone", !(await dc.store.users()).includes(six));
    let refused = false;
    try { await dc.client.refreshTokens(six); } catch { refused = true; }
    check("audit 2: a pair without its active marker does not load (no refresh)", refused);
    check("#6: a refresh does not bring back the token sign-in", (await db.select().from(connectUsers).where(eq(connectUsers.userId, six)))[0]?.reference === "cu_own");
    await db.update(connectUsers).set({ reference: "token" }).where(eq(connectUsers.userId, six));
    await db.update(connectTokens).set({ clientId: "another-app" }).where(eq(connectTokens.userId, six));
    check("#6: a pair of another Connect app is not loaded", (await dc.store.loadTokens(six)) === null);
    await forgetDefaultPair(db, six);
    check("#6: forgetDefaultPair drops the pair under the lock", !(await db.select().from(connectTokens).where(eq(connectTokens.userId, six)))[0]);
    // two lockers of the same people in opposite order both finish (one lock order)
    const order: string[] = [];
    await Promise.all([
      withUserLocks(db, [six, nineLike], async () => { order.push("a"); await new Promise((r) => setTimeout(r, 30)); }),
      withUserLocks(db, [nineLike, six], async () => { order.push("b"); }),
    ]);
    check("#6: locks taken in one order never wait on each other", order.length === 2);
  }

  // a dead grant: invalid_grant signs the person out once and never loops
  tokenAnswer = { status: 400, body: { error: "invalid_grant" } };
  const t3 = (await dc.store.loadTokens(other))!;
  await dc.store.saveTokens(other, { ...t3, expiresAt: Date.now() + 60_000 });
  check("invalid_grant: ensureFresh says signed out", (await dc.ensureFresh(other)) === "signed_out");
  const [ended] = await db.select().from(connectTokens).where(eq(connectTokens.userId, other));
  check("invalid_grant: the pair is gone, the reason kept", ended?.sealed === null && ended.endedReason === "ended");
  check("invalid_grant: no longer signed in", !(await db.select().from(connectUsers).where(eq(connectUsers.userId, other)))[0]);
  check("invalid_grant: one plain line for the sign-in screen", /signed in again|Sign in again/i.test((await dc.store.ended(other)) ?? ""));
  const posts = tokenPosts;
  let code = "";
  for (let i = 0; i < 3; i++) { try { await client.fetch(other, "/users/whoami"); } catch (e) { code = e instanceof OneConnectError ? e.code : String(e); } }
  check("invalid_grant: later calls fail reconnect_required", code === "reconnect_required", code);
  check("invalid_grant: nothing asks One again (no loop)", tokenPosts === posts, { before: posts, after: tokenPosts });
  check("invalid_grant: the refresh pass skips the person", !(await dc.store.users()).includes(other));
  check("invalid_grant: one log line, no token in it", logs.some((l) => /One ended a sign-in/.test(l)));
  tokenAnswer = null;

  // audit 2 H4: sign-in generations. A code and a bearer family made before the sign-in ended never answer after it,
  // and a new sign-in (a new generation) does not revive them.
  {
    const gen = newId("usr");
    await db.insert(users).values({ id: gen });
    const provider = new PgOAuthProvider(server.deps);
    const oc = { client_id: "h4_client", redirect_uris: ["http://127.0.0.1/cb"] } as never;
    const g0 = await signInGeneration(db, gen);
    const before = await provider.issue("h4_client", gen, ["search:read"], null, "fam_h4a");
    const pendingCode = "sac_h4_" + randomBytes(8).toString("hex");
    const { createHash } = await import("node:crypto");
    await db.insert(oauthCodes).values({ codeHash: createHash("sha256").update(pendingCode).digest("hex"), clientId: "h4_client", userId: gen, redirectUri: "http://127.0.0.1/cb", codeChallenge: "x", scopes: ["search:read"], resource: null, generation: g0, expiresAt: new Date(Date.now() + 60_000) });
    check("H4: a token of the current generation answers", (await provider.verifyAccessToken(before.access_token)).extra?.userId === gen);
    await endSignInGeneration(db, gen);
    check("H4: ending a sign-in moves the generation on", (await signInGeneration(db, gen)) === g0 + 1);
    check("H4: and drops unused codes", (await db.select().from(oauthCodes).where(eq(oauthCodes.userId, gen))).length === 0);
    // a code that was already in flight (re-inserted as if the end raced it) cannot be exchanged
    await db.insert(oauthCodes).values({ codeHash: createHash("sha256").update(pendingCode).digest("hex"), clientId: "h4_client", userId: gen, redirectUri: "http://127.0.0.1/cb", codeChallenge: "x", scopes: ["search:read"], resource: null, generation: g0, expiresAt: new Date(Date.now() + 60_000) });
    let codeRefused = false;
    try { await provider.exchangeAuthorizationCode(oc, pendingCode); } catch { codeRefused = true; }
    check("H4: a code of the ended generation issues nothing", codeRefused && (await db.select().from(oauthTokens).where(eq(oauthTokens.userId, gen))).length === 2);
    // a new sign-in: new tokens answer, the old ones still do not, even with their revoke undone by hand
    const after = await provider.issue("h4_client", gen, ["search:read"], null, "fam_h4b");
    await db.update(oauthTokens).set({ revokedAt: null }).where(eq(oauthTokens.familyId, "fam_h4a"));
    let oldAccess = "";
    try { await provider.verifyAccessToken(before.access_token); } catch (e) { oldAccess = e instanceof TokenProblem ? e.code : String(e); }
    check("H4: after a new sign-in, the old access token stays dead", oldAccess === "unauthorized", oldAccess);
    let oldRefresh = false;
    try { await provider.exchangeRefreshToken(oc, before.refresh_token); } catch { oldRefresh = true; }
    check("H4: and the old refresh token mints nothing", oldRefresh && (await db.select().from(oauthTokens).where(eq(oauthTokens.familyId, "fam_h4a"))).length === 2);
    check("H4: the new generation's token answers", (await provider.verifyAccessToken(after.access_token)).extra?.userId === gen);
    const rotated = await provider.exchangeRefreshToken(oc, after.refresh_token);
    check("H4: the new generation's refresh rotates", !!rotated.access_token);
    // One ending the sign-in (clearTokens with the failed pair) ends the generation too
    check("H4: One ending a sign-in moved that person's generation on", (await signInGeneration(db, other)) >= 1);
    await db.delete(oauthTokens).where(eq(oauthTokens.userId, gen));
  }

  // audit 3 High 1: one retirement, one transaction, both kinds of marker
  {
    const { retireAccount, signInLeft } = await import("../src/account-retire.js");
    const { inTxRetry, retireAccountTx } = await import("../src/signin-generation.js");
    const h1 = newId("usr");
    await db.insert(users).values({ id: h1 });
    await db.insert(connectUsers).values({ userId: h1, reference: "cu_from_an_own_app", connectUserId: "cu_from_an_own_app", clientId: "own-app", updatedAt: new Date() });
    await db.insert(connectTokens).values({ userId: h1, sealed: seal(randomBytes(32), h1, { accessToken: "a", refreshToken: "r", expiresAt: Date.now() + 60_000 }), expiresAt: new Date(Date.now() + 60_000), connectUserId: null, clientId: CLIENT_ID, updatedAt: new Date() });
    const provider = new PgOAuthProvider(server.deps);
    const b = await provider.issue("h1_client", h1, ["search:read"], null, "fam_h1");
    const g0 = await signInGeneration(db, h1);
    // a failure in the middle rolls the whole retirement back: never a gone grant with live local credentials
    let threw = false;
    try { await inTxRetry(db, async (tx) => { await retireAccountTx(tx, h1); throw new Error("crash after the retirement's statements"); }); } catch { threw = true; }
    const half = await signInLeft(db, h1);
    check("High 1: a crash mid-retirement leaves the whole sign-in (marker, pair, generation)", threw && half.marker && half.pair && (await signInGeneration(db, h1)) === g0);
    check("High 1: and its bearer still answers (nothing half-done)", (await provider.verifyAccessToken(b.access_token)).extra?.userId === h1);
    await retireAccount(db, h1);
    const left = await signInLeft(db, h1);
    check("High 1: retirement removes an own-app (cu_) marker too, as in off mode", !left.marker && !left.pair);
    check("High 1: and moves the generation on in the same step", (await signInGeneration(db, h1)) === g0 + 1);
    let dead = "";
    try { await provider.verifyAccessToken(b.access_token); } catch (e) { dead = e instanceof TokenProblem ? e.code : String(e); }
    check("High 1: the bearer of the retired sign-in is dead", dead === "unauthorized", dead);
    await db.delete(oauthTokens).where(eq(oauthTokens.userId, h1));
  }

  // audit 3 Medium 1: account first on both paths; a deadlock reruns the whole transaction
  {
    const { retireAccount } = await import("../src/account-retire.js");
    const { inTxRetry, isDeadlock } = await import("../src/signin-generation.js");
    let tries = 0;
    const v = await inTxRetry(db, async () => { tries++; if (tries < 3) throw Object.assign(new Error("deadlock detected"), { code: "40P01" }); return "done"; });
    check("Medium 1: a deadlock victim runs again, whole", v === "done" && tries === 3 && isDeadlock({ cause: { code: "40P01" } }));
    const provider = new PgOAuthProvider(server.deps);
    const oc = { client_id: "m1_client", redirect_uris: ["http://127.0.0.1/cb"] } as never;
    let errors = 0, liveAfter = 0;
    for (let i = 0; i < 12; i++) {
      const m1 = newId("usr");
      await db.insert(users).values({ id: m1 });
      const t = await provider.issue("m1_client", m1, ["search:read"], null, `fam_m1_${i}`);
      const [, retired] = await Promise.allSettled([provider.exchangeRefreshToken(oc, t.refresh_token), retireAccount(db, m1)]);
      if (retired.status === "rejected") errors++;
      // whatever won, nothing of the retired generation answers afterwards
      const rows = await db.select().from(oauthTokens).where(eq(oauthTokens.userId, m1));
      const gen = await signInGeneration(db, m1);
      liveAfter += rows.filter((r) => !r.revokedAt && r.generation === gen).length;
      await db.delete(oauthTokens).where(eq(oauthTokens.userId, m1));
    }
    check("Medium 1: refresh racing retirement never fails the retirement", errors === 0, errors);
    check("Medium 1: and leaves no live token in the account's current generation", liveAfter === 0, liveAfter);
  }

  // audit 3 High 5: the app's client id, not only the kind of sign-in
  {
    const { markerLive, activeClientId } = await import("../src/default-connect.js");
    const { retireOnGrantLoss, GRANT_GONE_MESSAGE } = await import("../src/connect.js");
    const ownEnv = { CONNECT: "own", ONE_CLIENT_ID: "own-a" } as never;
    check("High 5: the active app is the own app's client id", activeClientId(ownEnv) === "own-a");
    check("High 5: a marker of this own app counts", markerLive({ reference: "cu_1", clientId: "own-a" }, ownEnv));
    check("High 5: another own app's marker does not", !markerLive({ reference: "cu_1", clientId: "own-b" }, ownEnv));
    check("High 5: a legacy marker that names no app does not (sign in again)", !markerLive({ reference: "cu_1", clientId: null }, ownEnv));
    const defEnv = { CONNECT: "default", DEFAULT_APP: { clientId: CLIENT_ID } } as never;
    check("High 5: in default mode a token marker of another app does not count", !markerLive({ reference: TOKEN_REFERENCE, clientId: "other" }, defEnv) && markerLive({ reference: TOKEN_REFERENCE, clientId: CLIENT_ID }, defEnv));
    // a legacy pair (no app recorded) does not load
    const leg = newId("usr");
    await db.insert(users).values({ id: leg });
    const keys = memoryKeys();
    const lc = createDefaultConnect({ HOME: home, SECRETS: "file", ONE_API_URL: one.url, ALLOW_LOCAL_ONE: true } as never, { clientId: CLIENT_ID, brokerUrl: broker.url, redirectUri: `http://localhost:${PORT}/api/one/callback` }, db, { keys });
    await db.insert(connectUsers).values({ userId: leg, reference: TOKEN_REFERENCE, connectUserId: null, clientId: null, updatedAt: new Date() });
    await db.insert(connectTokens).values({ userId: leg, sealed: seal((await keys.get())!, leg, { accessToken: "a", refreshToken: "r", expiresAt: Date.now() + 3_600_000 }), expiresAt: new Date(Date.now() + 3_600_000), connectUserId: null, clientId: null, updatedAt: new Date() });
    check("High 5: a legacy pair with no app does not load", (await lc.store.loadTokens(leg)) === null);
    check("High 5: nor is it refreshed by the scheduler", !(await lc.store.users()).includes(leg));
    // key mode: One says the grant is gone -> the account is retired; the older, unclear 403 retires nothing
    const k = newId("usr");
    await db.insert(users).values({ id: k });
    await db.insert(connectUsers).values({ userId: k, reference: "cu_k", connectUserId: "cu_k", clientId: "own-a", updatedAt: new Date() });
    const provider = new PgOAuthProvider(server.deps);
    const kb = await provider.issue("h5_client", k, ["search:read"], null, "fam_h5");
    let message = "One will not act for this user: their consent was revoked, or the app is deactivated.";
    const fake = { runAction: async () => { throw new OneConnectError("reconnect_required", message, 403); } } as never;
    const wrapped = retireOnGrantLoss(fake, db);
    await wrapped.runAction(k, {} as never).catch(() => {});
    check("High 5: an unclear 403 retires nothing", !!(await db.select().from(connectUsers).where(eq(connectUsers.userId, k)))[0]);
    const { createRequire } = await import("node:module");
    const pkg = readFileSync(createRequire(import.meta.url).resolve("@withone/connect/server"), "utf8");
    check("High 5: the grant-gone words match the installed @withone/connect", pkg.includes(GRANT_GONE_MESSAGE));
    message = GRANT_GONE_MESSAGE;
    let rethrown = false;
    await wrapped.runAction(k, {} as never).catch((e) => { rethrown = e instanceof OneConnectError; });
    check("High 5: One saying the grant is gone (key mode) retires the account and the error goes on", rethrown && !(await db.select().from(connectUsers).where(eq(connectUsers.userId, k)))[0]);
    let dead = "";
    try { await provider.verifyAccessToken(kb.access_token); } catch (e) { dead = e instanceof TokenProblem ? e.code : String(e); }
    check("High 5: so its local bearer stops reading the cached index", dead === "unauthorized", dead);
    await db.delete(oauthTokens).where(eq(oauthTokens.userId, k));
  }

  // audit 3 High 2: an authorization given before a retirement never mints credentials after it
  {
    const { Hono } = await import("hono");
    const { finishPending, issueAgentSignIn, snapshotOf } = await import("../src/oauth.js");
    const { retireAccount } = await import("../src/account-retire.js");
    const { sidKey } = await import("../src/session.js");
    const { createHash } = await import("node:crypto");
    const ownDeps = { ...server.deps, env: { ...server.deps.env, CONNECT: "own", ONE_CLIENT_ID: "own-a" } } as typeof server.deps;
    const h2 = newId("usr");
    const sid = `sid_h2_${randomBytes(10).toString("hex")}`;
    const mark = async () => { await db.insert(connectUsers).values({ userId: h2, reference: "cu_h2", connectUserId: "cu_h2", clientId: "own-a", updatedAt: new Date() }).onConflictDoNothing(); };
    await db.insert(users).values({ id: h2 });
    await mark();
    await db.insert(dbSchema.sessions).values({ sid: sidKey(sid), userId: h2, generation: 0 });
    const pend = async (id: string) => {
      await db.insert(dbSchema.oauthPending).values({ id, clientId: "h2_client", redirectUri: "http://127.0.0.1/cb", state: "st", codeChallenge: "x", scopes: ["search:read"], resource: null, viewerSid: sidKey(sid), expiresAt: new Date(Date.now() + 60_000) });
      return (await db.select().from(dbSchema.oauthPending).where(eq(dbSchema.oauthPending.id, id)))[0]!;
    };
    const run = async (p: Awaited<ReturnType<typeof pend>>, snap: ReturnType<typeof snapshotOf>, consume = true) => {
      const app = new Hono();
      app.get("/x", (c) => finishPending(ownDeps, c as never, p, snap, { consume }));
      return new URL((await app.request("http://localhost/x")).headers.get("location") ?? "http://x/");
    };
    const u0 = (await db.select().from(users).where(eq(users.id, h2)))[0]!;
    const snap = snapshotOf(u0, sid);
    const ok = await run(await pend("pnd_h2_ok"), snap);
    check("High 2: a code is issued while the sign-in still holds", !!ok.searchParams.get("code"));
    const issuedCode = ok.searchParams.get("code")!;
    const [row] = await db.select().from(oauthCodes).where(eq(oauthCodes.codeHash, createHash("sha256").update(issuedCode).digest("hex")));
    check("High 2: stamped with the generation captured at authorization", row?.generation === snap.generation);
    const again = await run((await db.select().from(dbSchema.oauthPending).where(eq(dbSchema.oauthPending.id, "pnd_h2_ok")))[0] ?? { id: "pnd_h2_ok", clientId: "h2_client", redirectUri: "http://127.0.0.1/cb", state: "st" } as never, snap);
    check("High 2: the approval was consumed with the code (a second press gets no code)", !again.searchParams.get("code") && again.searchParams.get("error") === "access_denied");
    // the approval is given (snapshot), then the sign-in is retired, then the person signs in again
    const late = await pend("pnd_h2_late");
    await retireAccount(db, h2);
    await mark();
    await db.update(dbSchema.sessions).set({ generation: snap.generation + 1 }).where(eq(dbSchema.sessions.sid, sidKey(sid)));
    const before = (await db.select().from(oauthCodes).where(eq(oauthCodes.userId, h2))).length;
    const lateR = await run(late, snap);
    check("High 2: an approval from before the retirement gets no code in the next generation", !lateR.searchParams.get("code") && lateR.searchParams.get("error") === "access_denied" && (await db.select().from(oauthCodes).where(eq(oauthCodes.userId, h2))).length === before);
    // agent issuance: a click from before the retirement mints nothing
    let refused = false;
    try { await issueAgentSignIn(ownDeps, h2, { agentId: "claude-code", clientName: "Searchable for Claude Code", resource: "http://localhost/mcp", holds: snap }); } catch { refused = true; }
    check("High 2: an agent click from before the retirement mints no tokens", refused && (await db.select().from(oauthTokens).where(eq(oauthTokens.userId, h2))).length === 0);
    const fresh = snapshotOf((await db.select().from(users).where(eq(users.id, h2)))[0]!, sid);
    const ag = await issueAgentSignIn(ownDeps, h2, { agentId: "claude-code", clientName: "Searchable for Claude Code", resource: "http://localhost/mcp", holds: fresh });
    const [agRow] = await db.select().from(oauthTokens).where(eq(oauthTokens.userId, h2));
    check("High 2: a click in the current sign-in mints tokens stamped with its generation", !!ag.tokens.access_token && agRow?.generation === fresh.generation);
    // a browser session of another account (or none) never authorizes
    const other = { ...fresh, sid: `sid_nobody_${randomBytes(8).toString("hex")}` };
    let noSession = false;
    try { await issueAgentSignIn(ownDeps, h2, { agentId: "codex", clientName: "Searchable for Codex", resource: "http://localhost/mcp", holds: other }); } catch { noSession = true; }
    check("High 2: a session that is not bound to the account authorizes nothing", noSession);
    // audit 3 Medium 5: two approvals of one request at once give exactly one code
    const codesBefore = (await db.select().from(oauthCodes).where(eq(oauthCodes.userId, h2))).length;
    const twice = await pend("pnd_m5_twice");
    const [x, y] = await Promise.all([run(twice, fresh), run(twice, fresh)]);
    const got = [x, y].filter((u) => u.searchParams.get("code")).length;
    check("Medium 5: concurrent approvals of one request issue one code", got === 1 && (await db.select().from(oauthCodes).where(eq(oauthCodes.userId, h2))).length === codesBefore + 1, got);
    await db.delete(oauthTokens).where(eq(oauthTokens.userId, h2));
  }

  // audit 3 Low 1: the pod's internal stream lives while its credential answers; a sample browser stream checks its session
  {
    process.env.SEARCHABLE_TEST_EVENTS_RECHECK_MS = "150";
    const base = `http://localhost:${PORT}`;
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
    const e = server.deps.env as typeof server.deps.env & { POD?: boolean; INTERNAL_TOKEN?: string };
    const saved = { POD: e.POD, INTERNAL_TOKEN: e.INTERNAL_TOKEN, ONE_CLIENT_ID: e.ONE_CLIENT_ID };
    const itok = `itok_${randomBytes(16).toString("hex")}`;
    Object.assign(e, { POD: true, INTERNAL_TOKEN: itok, ONE_CLIENT_ID: "pod-app" });
    try {
      await db.insert(users).values({ id: "usr_pod_owner" }).onConflictDoNothing();
      await db.insert(connectUsers).values({ userId: "usr_pod_owner", reference: "cu_pod", connectUserId: "cu_pod", clientId: "pod-app", updatedAt: new Date() }).onConflictDoNothing();
      const podStream = await fetch(`${base}/api/v1/events`, { headers: { authorization: `Bearer ${itok}` } });
      check("Low 1: the pod's internal bearer opens the event stream", podStream.status === 200, podStream.status);
      const reader = podStream.body!.getReader();
      const early = await Promise.race([reader.read().then((r) => (r.done ? "ended" : "data")), new Promise<string>((ok) => setTimeout(() => ok("open"), 700))]);
      check("Low 1: and it stays open past several rechecks (no browser session needed)", early !== "ended", early);
      e.INTERNAL_TOKEN = `itok_${randomBytes(16).toString("hex")}`;
      let ended = false;
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && !ended) { const r = await Promise.race([reader.read(), new Promise<null>((ok) => setTimeout(() => ok(null), 300))]); if (r?.done) ended = true; }
      await reader.cancel().catch(() => {});
      check("Low 1: it closes once that credential no longer answers", ended);
    } finally {
      Object.assign(e, saved);
      await db.delete(connectUsers).where(eq(connectUsers.userId, "usr_pod_owner"));
    }
    // a sample browser stream: its session is checked like any browser's
    const first = await fetch(`${base}/api/v1/sources/sample`, { method: "POST", headers: { origin: base } });
    const cookie = first.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const sampleStream = await fetch(`${base}/api/v1/events`, { headers: { cookie } });
    check("Low 1: the Acme sample opens a stream", sampleStream.status === 200, sampleStream.status);
    const sampleEnded = ends(sampleStream, 3_000);
    await fetch(`${base}/api/v1/signout`, { method: "POST", headers: { cookie, origin: base } });
    check("Low 1: signing the sample browser out closes its stream", await sampleEnded);
  }

  // audit 4 item 3: in off mode a current browser's Disconnect still cleans up (generation-checked); a stale one does nothing
  {
    const { sidKey } = await import("../src/session.js");
    const base = `http://localhost:${PORT}`;
    const off = newId("usr");
    await db.insert(users).values({ id: off });
    await db.insert(connectUsers).values({ userId: off, reference: "cu_off", connectUserId: "cu_off", clientId: "own-a", updatedAt: new Date() });
    const g = await signInGeneration(db, off);
    const fresh = `sid_off_${randomBytes(12).toString("hex")}`, stale = `sid_off_${randomBytes(12).toString("hex")}`;
    await db.insert(dbSchema.sessions).values([{ sid: sidKey(fresh), userId: off, generation: g }, { sid: sidKey(stale), userId: off, generation: g - 1 }]);
    const post = (sid: string) => fetch(`${base}/api/v1/connect/disconnect`, { method: "POST", headers: { cookie: `search_sid=${sid}`, origin: base } });
    const r1 = await post(stale);
    check("audit 4: off mode, a stale browser's Disconnect leaves the marker and generation", r1.status === 204 && !!(await db.select().from(connectUsers).where(eq(connectUsers.userId, off)))[0] && (await signInGeneration(db, off)) === g);
    const r2 = await post(fresh);
    check("audit 4: off mode, a current browser's Disconnect still retires the sign-in", r2.status === 204 && !(await db.select().from(connectUsers).where(eq(connectUsers.userId, off)))[0] && (await signInGeneration(db, off)) === g + 1);
  }

  // audit 4 item 2: own-mode grant loss on raw responses, only the failing grant version, durable retry
  {
    const { retireOnGrantLoss, GRANT_GONE_MESSAGE, GRANT_GONE_WORDS, KEY_REFUSAL_TYPE, isGrantGoneResponse } = await import("../src/connect.js");
    const { retryRetirements } = await import("../src/account-retire.js");
    const { retirementWaiting } = await import("../src/session.js");
    const { createRequire } = await import("node:module");
    const pkg = readFileSync(createRequire(import.meta.url).resolve("@withone/connect/server"), "utf8");
    check("audit 4: the raw grant-gone words match the installed @withone/connect", pkg.includes(KEY_REFUSAL_TYPE) && GRANT_GONE_WORDS.every((w) => pkg.includes(w)));
    const refusal = (message: string, status = 403) => new Response(JSON.stringify({ type: KEY_REFUSAL_TYPE, status, message, correlationId: "c1" }), { status });
    check("audit 4: a raw 403 with One's grant-gone words is recognised", await isGrantGoneResponse(refusal(GRANT_GONE_WORDS[0]!)));
    check("audit 4: app paused is not a lost grant", !(await isGrantGoneResponse(refusal("This application has been deactivated."))));
    const mk = async () => {
      const id = newId("usr");
      await db.insert(users).values({ id });
      await db.insert(connectUsers).values({ userId: id, reference: `cu_${id}`, connectUserId: `cu_${id}`, clientId: "own-a", updatedAt: new Date() });
      return id;
    };
    const markerOf = async (id: string) => (await db.select().from(connectUsers).where(eq(connectUsers.userId, id)))[0];
    // (a) raw fetch
    const a = await mk();
    const rawClient = retireOnGrantLoss({ fetch: async () => refusal(GRANT_GONE_WORDS[1]!) } as never, db);
    const res = await rawClient.fetch(a, "/v1/whatever");
    check("audit 4: a raw-fetch refusal retires the account and the response goes on", res.status === 403 && !(await markerOf(a)));
    // (b) a late refusal of an older grant leaves a newer sign-in alone
    const b = await mk();
    const late = retireOnGrantLoss({ runAction: async (u: string) => {
      await db.update(connectUsers).set({ reference: "cu_newer", updatedAt: new Date(Date.now() + 1000) }).where(eq(connectUsers.userId, u));
      throw new OneConnectError("reconnect_required", GRANT_GONE_MESSAGE, 403);
    } } as never, db);
    await late.runAction(b, {} as never).catch(() => {});
    check("audit 4: a refusal of an older grant version does not retire the newer sign-in", (await markerOf(b))?.reference === "cu_newer");
    // (c) retirement fails: no success line, a durable retry row, signed out meanwhile, then the scheduler's pass retires it
    const c = await mk();
    const failing = new Proxy(db, { get(t, p, r) { if (p === "transaction") return () => Promise.reject(new Error("database down for this test")); return Reflect.get(t, p, r); } }) as typeof db;
    const lines: string[] = [];
    const broken = retireOnGrantLoss({ runAction: async () => { throw new OneConnectError("reconnect_required", GRANT_GONE_MESSAGE, 403); } } as never, failing, (l) => lines.push(l));
    await broken.runAction(c, {} as never).catch(() => {});
    check("audit 4: a failed retirement never logs success", !lines.some((l) => /they are signed out here/.test(l)) && lines.some((l) => /failed/.test(l)));
    check("audit 4: it leaves a durable retry and the account reads as signed out", (await retirementWaiting(db, c)) && !!(await markerOf(c)));
    const cb = await new PgOAuthProvider(server.deps).issue("rt_client", c, ["search:read"], null, "fam_rt");
    const ownDeps = { ...server.deps, env: { ...server.deps.env, CONNECT: "own", ONE_CLIENT_ID: "own-a" } } as typeof server.deps;
    const { resolveBearer } = await import("../src/oauth.js");
    let refusedBearer = false;
    try { await resolveBearer(ownDeps, new PgOAuthProvider(ownDeps), `Bearer ${cb.access_token}`, "api"); } catch { refusedBearer = true; }
    check("audit 4: a bearer is refused while the sign-out waits", refusedBearer);
    const left = await retryRetirements(db);
    check("audit 4: the scheduler's retry retires it and clears the row", left === 0 && !(await markerOf(c)) && !(await retirementWaiting(db, c)));
    await db.delete(oauthTokens).where(eq(oauthTokens.userId, c));
  }

  // disconnect drops everything
  const third = newId("usr");
  await db.insert(users).values({ id: third });
  const s3 = client.startAuthorization();
  const a3 = new URL(s3.redirectUrl);
  await client.completeAuthorization({ userId: third, url: `http://localhost:${PORT}/api/one/callback?code=c2&state=${a3.searchParams.get("state")}`, getCookie: (n) => (n === s3.cookie.name ? s3.cookie.value : undefined) });
  await client.disconnect(third);
  check("disconnect drops the pair and the sign-in", !(await db.select().from(connectTokens).where(eq(connectTokens.userId, third)))[0] && !(await db.select().from(connectUsers).where(eq(connectUsers.userId, third)))[0]);
} finally {
  await server.stop();
  await one.close();
  await broker.close();
  rmSync(home, { recursive: true, force: true });
}

const all = written.join("") + logs.join("\n");
check("no token and no secret in any output", !issued.some((t) => all.includes(t)) && !all.includes(FAKE_SECRET));

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);

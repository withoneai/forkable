// Smoke test for "Create my Connect app" and the .env/store reconcile rule.
// No network, no database, no Keychain: a stub `one` on PATH plays the CLI
// (link on stderr, a pause, ids into .env, JSON on stdout) and the store is
// the 0600 file in a temp REMAIL_HOME.
//
//   cd server && pnpm exec tsx scripts/smoke-connect-create.ts

import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";

process.env.REMAIL_SECRETS = "file";
for (const n of ["ONE_CLIENT_ID", "ONE_CLIENT_SECRET", "ONE_CONNECT_KEY", "ONE_REDIRECT_URI", "ONE_PERMISSION_SET"]) delete process.env[n];

const { readConnectEnv, resolveConnect, connectConfigured } = await import("../src/config.js");
const { ConnectStore } = await import("../src/connect-store.js");
const { ConnectCreator } = await import("../src/connect-create.js");
const { createConnectSetup } = await import("../src/connect-setup.js");
const { setupRoutes } = await import("../src/routes/setup.js");
const { errorToResponse } = await import("../src/errors.js");
type ServerEnv = import("../src/config.js").ServerEnv;
type ConnectSetupResponse = import("@remail/core/connect-setup").ConnectSetupResponse;

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SECRET = "one_secret_aaaaaaaaaaaaaaaaaaaa1111";
const KEY = "sk_live_bbbbbbbbbbbbbbbb2222";
const OLD_SECRET = "one_secret_oldoldoldoldoldold9999";
const OLD_KEY = "sk_live_oldoldoldoldold8888";

// ---- 1. The resolver --------------------------------------------------------
{
  const r0 = resolveConnect({}, {}, 51789);
  check("nothing set: no source", r0.source === null && !r0.values.ONE_CLIENT_ID);

  const r1 = resolveConnect({ ONE_CLIENT_ID: "app_A" }, {}, 51789);
  check(".env id only: source env, redirect defaults to the pinned port", r1.source === "env" && r1.values.ONE_CLIENT_ID === "app_A" && r1.values.ONE_REDIRECT_URI === "http://localhost:51789/api/one/callback" && !r1.values.ONE_CLIENT_SECRET);

  const r2 = resolveConnect({ ONE_CLIENT_ID: "app_A", ONE_PERMISSION_SET: "ps_env" }, { ONE_CLIENT_ID: "app_A", ONE_CLIENT_SECRET: SECRET, ONE_CONNECT_KEY: KEY, ONE_PERMISSION_SET: "ps_store" }, 51789);
  check("same app in .env and store: secrets from the store, ids from .env", r2.values.ONE_CLIENT_SECRET === SECRET && r2.values.ONE_CONNECT_KEY === KEY && r2.values.ONE_PERMISSION_SET === "ps_env" && !r2.shadowedClientId);

  const r3 = resolveConnect({ ONE_CLIENT_ID: "app_A", ONE_CLIENT_SECRET: SECRET, ONE_CONNECT_KEY: KEY }, { ONE_CLIENT_ID: "app_B", ONE_CLIENT_SECRET: OLD_SECRET, ONE_CONNECT_KEY: OLD_KEY, ONE_PERMISSION_SET: "ps_B" }, 51789);
  check("newer .env app wins over an old store app, with .env secrets", r3.values.ONE_CLIENT_ID === "app_A" && r3.values.ONE_CLIENT_SECRET === SECRET && r3.values.ONE_CONNECT_KEY === KEY && r3.values.ONE_PERMISSION_SET === undefined);
  check("the old store app is reported as shadowed", r3.shadowedClientId === "app_B");

  const r4 = resolveConnect({ ONE_CLIENT_ID: "app_A" }, { ONE_CLIENT_ID: "app_B", ONE_CLIENT_SECRET: OLD_SECRET, ONE_CONNECT_KEY: OLD_KEY }, 51789);
  check("an old store app's secrets never pair with the .env app", r4.values.ONE_CLIENT_ID === "app_A" && !r4.values.ONE_CLIENT_SECRET && !r4.values.ONE_CONNECT_KEY);

  const r5 = resolveConnect({ ONE_CLIENT_SECRET: OLD_SECRET }, { ONE_CLIENT_ID: "app_B", ONE_CLIENT_SECRET: SECRET, ONE_CONNECT_KEY: KEY, ONE_REDIRECT_URI: "http://localhost:51789/api/one/callback" }, 51789);
  check("no .env id: the store is the unit, a stray .env secret is ignored", r5.source === "store" && r5.values.ONE_CLIENT_SECRET === SECRET);

  const dir = mkdtempSync(join(tmpdir(), "remail-env-"));
  writeFileSync(join(dir, ".env"), "ONE_CLIENT_ID=app_A\nONE_CLIENT_SECRET=\nONE_CONNECT_KEY=\nONE_PERMISSION_SET=ps_A\n");
  const e1 = readConnectEnv(dir, {});
  check("empty ONE_CLIENT_SECRET= / ONE_CONNECT_KEY= lines count as unset", e1.ONE_CLIENT_ID === "app_A" && !("ONE_CLIENT_SECRET" in e1) && !("ONE_CONNECT_KEY" in e1));
  writeFileSync(join(dir, ".env.local"), "ONE_CLIENT_ID=app_L\n");
  const e2 = readConnectEnv(dir, {});
  check(".env.local wins over .env", e2.ONE_CLIENT_ID === "app_L" && e2.ONE_PERMISSION_SET === "ps_A");
  check("the shell wins over both", readConnectEnv(dir, { ONE_CLIENT_ID: "app_S" }).ONE_CLIENT_ID === "app_S");
  rmSync(dir, { recursive: true, force: true });
}

// ---- 2. Routes with a stub `one` on PATH -------------------------------------
const root = mkdtempSync(join(tmpdir(), "remail-root-"));
const home = mkdtempSync(join(tmpdir(), "remail-home-"));
const bin = mkdtempSync(join(tmpdir(), "remail-bin-"));
const empty = mkdtempSync(join(tmpdir(), "remail-empty-"));
writeFileSync(
  join(bin, "one"),
  `#!/bin/sh
# Stub One CLI. STUB_MODE picks the answer.
if [ "$2" = "whoami" ]; then
  case "$STUB_MODE" in
    logged_out) echo '{"error":"Not logged in."}'; exit 1 ;;
    node) echo '{"error":"old node","code":"NODE_UPGRADE_REQUIRED","upgrade":"nvm install 22"}'; exit 1 ;;
  esac
  echo '{"user":{"id":"u1"}}'; exit 0
fi
if [ "$2" = "connect" ] && [ "$3" = "create" ]; then
  [ -n "$ONE_CLIENT_ID" ] && { echo '{"error":"leaked ONE_CLIENT_ID into the child"}'; exit 1; }
  echo "Create the app in the browser: https://app.withone.ai/cli/connect/new?env=.env&port=1&state=s#z=fragment" >&2
  sleep "\${STUB_SLEEP:-1}"
  if [ "$STUB_MODE" = "bad_config" ]; then echo '{"error":"Unknown action gmail.fake"}'; exit 1; fi
  printf 'ONE_CLIENT_ID=app_new_1234\\nONE_REDIRECT_URI=http://localhost:51789/api/one/callback\\nONE_PERMISSION_SET=ps-new-5678\\nONE_CLIENT_SECRET=\\nONE_CONNECT_KEY=\\n' > .env
  echo '{"outcome":"created","clientId":"app_new_1234","permissionSetId":"ps-new-5678","redirectUris":["http://localhost:51789/api/one/callback"],"envFile":".env"}'
  exit 0
fi
echo '{"error":"unknown"}'; exit 1
`,
);
chmodSync(join(bin, "one"), 0o755);
const realPath = process.env.PATH ?? "";
process.env.PATH = `${bin}:${realPath}`;

const env = { ROOT: root, PORT: 51789, HOME: home, LOCAL: true } as ServerEnv;
const store = new ConnectStore(home);
let rebuilt = 0;
const setup = await createConnectSetup(env, store, () => { rebuilt++; });
const app = new Hono();
app.use("*", async (c, next) => {
  (c as unknown as { set(k: string, v: unknown): void }).set("deps", { env, connectSetup: setup });
  await next();
});
app.onError((err, c) => errorToResponse(c as never, err));
app.route("/", setupRoutes as never);

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: ConnectSetupResponse & { error?: { code: string } } }> {
  const res = await app.request(path, { method, headers: { host: "localhost:51789", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: (await res.json()) as never };
}
async function untilDone(): Promise<ConnectSetupResponse> {
  for (let i = 0; i < 100; i++) {
    const { json } = await call("GET", "/setup/connect");
    if (json.create.phase === "done" || json.create.phase === "failed") return json;
    await sleep(100);
  }
  throw new Error("create never finished");
}

{
  const g = await call("GET", "/setup/connect");
  check("GET: nothing set, create idle", g.status === 200 && !g.json.configured && g.json.clientId === null && g.json.create.phase === "idle" && !g.json.needsSecrets);

  const remote = await app.request("/setup/connect", { headers: { host: "remail.example.com" } });
  check("GET from another host is refused", remote.status === 403);

  // Logged out, then an old Node.
  process.env.STUB_MODE = "logged_out";
  let p = await call("POST", "/setup/connect/create");
  check("CLI not logged in: failed, not_logged_in", p.json.create.phase === "failed" && p.json.create.error?.code === "not_logged_in", p.json.create);
  process.env.STUB_MODE = "node";
  p = await call("POST", "/setup/connect/create");
  check("NODE_UPGRADE_REQUIRED: failed, node_upgrade with the upgrade command", p.json.create.error?.code === "node_upgrade" && p.json.create.error?.upgrade === "nvm install 22", p.json.create);

  // No `one` on PATH.
  process.env.PATH = empty;
  p = await call("POST", "/setup/connect/create");
  check("no One CLI on PATH: failed, cli_missing", p.json.create.error?.code === "cli_missing", p.json.create);
  process.env.PATH = `${bin}:${realPath}`;

  // A config the CLI refuses.
  process.env.STUB_MODE = "bad_config";
  process.env.STUB_SLEEP = "0";
  await call("POST", "/setup/connect/create");
  const bad = await untilDone();
  check("CLI error answer: failed with its message", bad.create.phase === "failed" && bad.create.error?.code === "failed" && /Unknown action/.test(bad.create.error?.message ?? ""), bad.create);

  // The happy path: link at once, approval later, ids from .env, then the two secrets.
  process.env.STUB_MODE = "ok";
  process.env.STUB_SLEEP = "1";
  process.env.ONE_CLIENT_ID = "stale_in_this_process";
  const [a, b] = await Promise.all([call("POST", "/setup/connect/create"), call("POST", "/setup/connect/create")]);
  delete process.env.ONE_CLIENT_ID;
  check("POST create answers with the approval link while it waits", a.json.create.phase === "waiting" && a.json.create.link?.startsWith("https://app.withone.ai/cli/connect/new?") === true, a.json.create);
  check("a second POST joins the same run", a.json.create.startedAt === b.json.create.startedAt);
  check("expiresAt is about 10 minutes out", Math.abs(Date.parse(a.json.create.expiresAt!) - Date.now() - 600_000) < 5_000);
  const done = await untilDone();
  check("approved: outcome created, client id back", done.create.phase === "done" && done.create.outcome === "created" && done.create.clientId === "app_new_1234", done.create);
  check("the child never saw this process's ONE_CLIENT_ID", done.create.error === null);
  check("after approval the server reads the new ids from .env", done.source === "env" && done.clientId === "app_new_1234" && env.ONE_PERMISSION_SET === "ps-new-5678");
  check("then asks for only the two secrets", done.needsSecrets && !done.configured && JSON.stringify(done.missing) === JSON.stringify(["ONE_CLIENT_SECRET", "ONE_CONNECT_KEY"]), done);
  check("the Connect client was rebuilt", rebuilt > 0);

  const saved = await call("POST", "/setup/connect", { ONE_CLIENT_SECRET: SECRET, ONE_CONNECT_KEY: KEY });
  check("saving the two secrets turns sign-in on", saved.status === 200 && saved.json.configured && !saved.json.needsSecrets && connectConfigured(env), saved.json);
  const sv = await store.values();
  check("the store keeps them as a unit with the .env app's ids", sv.ONE_CLIENT_ID === "app_new_1234" && sv.ONE_PERMISSION_SET === "ps-new-5678" && sv.ONE_CLIENT_SECRET === SECRET);
  check("no response carries a secret", !JSON.stringify(saved.json).includes(SECRET) && !JSON.stringify(saved.json).includes(KEY));
  check(".env still has no secret in it", !readFileSync(join(root, ".env"), "utf8").includes(SECRET));

  const conflict = await call("POST", "/setup/connect", { ONE_CLIENT_ID: "some_other_app", ONE_CLIENT_SECRET: SECRET });
  check("a different client id while .env names an app: 409 env_app", conflict.status === 409 && conflict.json.error?.code === "env_app", conflict);

  // `pnpm connect` in a terminal writes a newer app: GET notices, and the old store app is shadowed, its secrets unused.
  writeFileSync(join(root, ".env"), "ONE_CLIENT_ID=app_newer_9999\nONE_CLIENT_SECRET=\nONE_CONNECT_KEY=\n");
  const newer = await call("GET", "/setup/connect");
  check("GET picks up a new .env app without a restart", newer.json.clientId === "app_newer_9999" && newer.json.needsSecrets && !newer.json.configured);
  check("the old app saved here is shadowed and its secrets are not used", newer.json.shadowed?.hint === "1234" && !env.ONE_CLIENT_SECRET);
  const half = await call("POST", "/setup/connect", { ONE_CLIENT_SECRET: SECRET });
  const hv = await store.values();
  check("saving one secret for the new app drops the old app's key from the store", hv.ONE_CLIENT_ID === "app_newer_9999" && !hv.ONE_CONNECT_KEY && !hv.ONE_PERMISSION_SET && JSON.stringify(half.json.missing) === JSON.stringify(["ONE_CONNECT_KEY"]));
  check("and the shadow note is gone", half.json.shadowed === null);

  // No .env app: the store is the unit again (the dashboard path).
  rmSync(join(root, ".env"));
  await store.set({ ONE_CONNECT_KEY: KEY });
  const storeOnly = await call("GET", "/setup/connect");
  check("no .env id: the store app runs (dashboard path)", storeOnly.json.source === "store" && storeOnly.json.configured && storeOnly.json.clientId === "app_newer_9999");
}

// ---- 3. Timeout and cancel ---------------------------------------------------
{
  process.env.STUB_MODE = "ok";
  process.env.STUB_SLEEP = "10";
  const short = new ConnectCreator({ root, onApproved: async () => {}, timeoutMs: 1500 });
  const s1 = await short.start();
  check("timeout run: link out first", s1.phase === "waiting");
  for (let i = 0; i < 80 && short.running; i++) await sleep(100);
  check("killed on timeout with code timeout", short.get().phase === "failed" && short.get().error?.code === "timeout", short.get());

  const c = new ConnectCreator({ root, onApproved: async () => {} });
  await c.start();
  c.cancel();
  for (let i = 0; i < 80 && c.running; i++) await sleep(100);
  check("cancel stops the run", c.get().error?.code === "cancelled", c.get());
}

rmSync(root, { recursive: true, force: true });
rmSync(home, { recursive: true, force: true });
rmSync(bin, { recursive: true, force: true });
rmSync(empty, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

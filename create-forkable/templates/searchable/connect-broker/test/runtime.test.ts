// The broker in the real Workers runtime (workerd, through Miniflare), not in Node.
//
// Why: the Node tests call `handle` with an in-memory upstream, so a runtime-only error passes them.
// That happened once: `redirect: "error"` is fine in Node but Workers fetch throws on it, so every
// real token request answered 502 after a deploy (audit 3). Here `wrangler deploy --dry-run` builds
// the exact bundle a deploy uploads, and it runs in workerd; its fetch to https://api.withone.ai is routed by
// Miniflare's outbound service to a stub One listening on localhost.

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { execFileSync } from "node:child_process";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

const REDIRECT = "http://localhost:52289/api/one/callback";
const here = new URL(".", import.meta.url).pathname;

interface Hit { url: string; auth: string | null; body: string }
const hits: Hit[] = [];
/** What the stub One answers next. */
let next: { status: number; body?: string; headers?: Record<string, string> } = { status: 200 };

let stub: Server;
let stubPort = 0;
let mf: Miniflare;
let dir: string;

const read = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => resolve(s)); });

before(async () => {
  stub = createServer(async (req, res) => {
    hits.push({ url: req.url ?? "", auth: req.headers.authorization ?? null, body: await read(req) });
    res.writeHead(next.status, { "Content-Type": "application/json", ...(next.headers ?? {}) });
    res.end(next.body ?? "");
  });
  await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
  stubPort = (stub.address() as { port: number }).port;

  dir = mkdtempSync(join(tmpdir(), "sx-broker-rt-"));
  // the exact bundle `wrangler deploy` would upload (no account needed for a dry run)
  execFileSync(join(here, "../node_modules/.bin/wrangler"), ["deploy", "--dry-run", "--outdir", dir], { cwd: join(here, ".."), stdio: "ignore", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
  const out = join(dir, "index.js");

  // Miniflare 5 takes a `workers` array; the v4 shape below converts to it
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: readFileSync(out, "utf8"),
    compatibilityDate: "2026-10-01",
    bindings: { ONE_CLIENT_ID: "client-id", ONE_CLIENT_SECRET: "runtime-test-secret", ALLOWED_REDIRECT_URIS: REDIRECT },
    // every outbound fetch the Worker makes lands on the stub One on localhost, path kept
    outboundService: async (request) => {
      const u = new URL(request.url);
      assert.equal(u.origin, "https://api.withone.ai", "the Worker only ever calls One's production origin");
      return fetch(`http://127.0.0.1:${stubPort}${u.pathname}`, { method: request.method, headers: request.headers, body: await request.text(), redirect: "manual" });
    },
  }));
  await mf.ready;
});

after(async () => {
  await mf?.dispose();
  await new Promise<void>((r) => stub?.close(() => r()));
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const token = (form: Record<string, string>) =>
  mf.dispatchFetch("https://searchable.one.new/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });

test("in workerd: a code exchange reaches One with the Worker's credentials and the token comes back", async () => {
  hits.length = 0;
  next = { status: 200, body: JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 3600, connect_user_id: "cu_rt" }) };
  const res = await token({ grant_type: "authorization_code", code: "c", redirect_uri: REDIRECT, code_verifier: "v" });
  assert.equal(res.status, 200, "a runtime-only fetch error (like redirect: \"error\") would make this a 502");
  assert.deepEqual(await res.json(), { access_token: "a", refresh_token: "r", expires_in: 3600, connect_user_id: "cu_rt" });
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.url, "/oauth/token");
  assert.equal(hits[0]!.auth, `Basic ${btoa("client-id:runtime-test-secret")}`);
});

test("in workerd: a refresh refused by One comes back as One's definitive OAuth error", async () => {
  next = { status: 400, body: JSON.stringify({ error: "invalid_grant", error_description: "gone" }) };
  const res = await token({ grant_type: "refresh_token", refresh_token: "old" });
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { error: string }).error, "invalid_grant");
  assert.equal(res.headers.get("X-Searchable-Broker"), "upstream");
  assert.equal(res.headers.get("X-Searchable-One-Answer"), "oauth-error");
});

test("in workerd: a redirect from upstream is not followed and reads as a lost answer", async () => {
  hits.length = 0;
  next = { status: 302, headers: { Location: `http://127.0.0.1:${stubPort}/elsewhere` } };
  const res = await token({ grant_type: "refresh_token", refresh_token: "old" });
  assert.equal(res.status, 502);
  assert.equal(res.headers.get("X-Searchable-Broker"), "upstream");
  assert.equal(res.headers.get("X-Searchable-One-Answer"), "unclear");
  assert.equal(res.headers.get("Location"), null);
  assert.equal(hits.length, 1, "the redirect was not followed");
});

test("in workerd: the health page answers", async () => {
  const res = await mf.dispatchFetch("https://searchable.one.new/health");
  assert.deepEqual(await res.json(), { ok: true, app: "searchable-connect", ready: true });
});

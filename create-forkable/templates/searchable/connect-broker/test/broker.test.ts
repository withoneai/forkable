import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanForm, handle, oneApiOrigin, readCapped, type Env } from "../src/broker.ts";

const REDIRECT = "http://localhost:52289/api/one/callback";
const env: Env = { ONE_CLIENT_ID: "client-id", ONE_CLIENT_SECRET: "s3cret-value", ALLOWED_REDIRECT_URIS: `${REDIRECT}, http://127.0.0.1:52289/api/one/callback` };

interface Seen { url: string; auth: string | null; body: string }

const upstream = (seen: Seen[], status = 200, body: unknown = { access_token: "a", refresh_token: "r", expires_in: 3600 }): typeof fetch =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), auth: new Headers(init?.headers).get("Authorization"), body: String(init?.body) });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

const post = (form: Record<string, string> | string, headers: Record<string, string> = {}): Request =>
  new Request("https://broker.example/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic cGxhY2Vob2xkZXI6cGxhY2Vob2xkZXI=", ...headers },
    body: typeof form === "string" ? form : new URLSearchParams(form).toString(),
  });

const exchange = { grant_type: "authorization_code", code: "the-code", redirect_uri: REDIRECT, code_verifier: "the-verifier" };

test("the code exchange goes to One with the real client id and secret, and the answer comes back unchanged", async () => {
  const seen: Seen[] = [];
  const res = await handle(post(exchange), env, upstream(seen));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { access_token: "a", refresh_token: "r", expires_in: 3600 });
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.url, "https://api.withone.ai/oauth/token");
  assert.equal(seen[0]!.auth, `Basic ${btoa("client-id:s3cret-value")}`, "the caller's own Authorization header is dropped");
  assert.equal(seen[0]!.body, new URLSearchParams(exchange).toString());
});

test("the refresh goes through with only its two fields", async () => {
  const seen: Seen[] = [];
  const res = await handle(post({ grant_type: "refresh_token", refresh_token: "old" }), env, upstream(seen));
  assert.equal(res.status, 200);
  assert.equal(seen[0]!.body, "grant_type=refresh_token&refresh_token=old", "nothing else is passed along");
});

test("unknown, duplicate or foreign fields are refused, never dropped (audit 6.2 #12)", async () => {
  const cases: (Record<string, string> | string)[] = [
    { grant_type: "refresh_token", refresh_token: "old", client_secret: "guess" },
    { grant_type: "refresh_token", refresh_token: "old", scope: "more" },
    { ...exchange, client_id: "someone-else" },
    "grant_type=refresh_token&refresh_token=a&refresh_token=b",
    "grant_type=refresh_token&grant_type=refresh_token&refresh_token=a",
  ];
  for (const form of cases) {
    const seen: Seen[] = [];
    const res = await handle(post(form), env, upstream(seen));
    assert.equal(res.status, 400, JSON.stringify(form));
    assert.equal(seen.length, 0, "One is never called");
  }
  const own = await handle(post({ ...exchange, client_id: "client-id" }), env, upstream([]));
  assert.equal(own.status, 200, "the Worker's own client_id is allowed");
});

test("One's own refusal is passed back as it is", async () => {
  const seen: Seen[] = [];
  const res = await handle(post({ grant_type: "refresh_token", refresh_token: "dead" }), env, upstream(seen, 400, { error: "invalid_grant" }));
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "invalid_grant", error_description: "The sign-in is no longer valid. Sign in again." });
});

test("the secret never appears in any answer", async () => {
  const answers = [
    await handle(new Request("https://broker.example/"), env),
    await handle(post(exchange), env, upstream([])),
    await handle(post({ grant_type: "password" }), env, upstream([])),
    await handle(post(exchange), env, (async () => { throw new Error("s3cret-value in an error"); }) as typeof fetch),
  ];
  for (const res of answers) {
    const text = await res.text();
    assert.ok(!text.includes("s3cret-value"), text);
    assert.ok(![...res.headers.values()].some((v) => v.includes("s3cret-value")));
  }
});

test("refusals that never reach One", async () => {
  const cases: [string, Request, number, string][] = [
    ["another grant", post({ grant_type: "client_credentials" }), 400, "unsupported_grant_type"],
    ["no grant", post({ code: "x" }), 400, "unsupported_grant_type"],
    ["a redirect that is not Searchable's", post({ ...exchange, redirect_uri: "https://evil.example/cb" }), 400, "invalid_request"],
    ["no verifier", post({ grant_type: "authorization_code", code: "c", redirect_uri: REDIRECT }), 400, "invalid_request"],
    ["a field given twice", post(`grant_type=refresh_token&refresh_token=a&refresh_token=b`), 400, "invalid_request"],
    ["a web page", post(exchange, { Origin: "https://evil.example" }), 403, "invalid_request"],
    ["a JSON body", new Request("https://broker.example/oauth/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), 415, "invalid_request"],
    ["a GET", new Request("https://broker.example/oauth/token"), 405, "invalid_request"],
    ["another path", new Request("https://broker.example/v1/passthrough", { method: "POST" }), 404, "not_found"],
    ["a huge body", post({ grant_type: "refresh_token", refresh_token: "x".repeat(20_000) }), 413, "invalid_request"],
  ];
  for (const [name, request, status, error] of cases) {
    const seen: Seen[] = [];
    const res = await handle(request, env, upstream(seen));
    assert.equal(res.status, status, name);
    assert.equal(((await res.json()) as { error: string }).error, error, name);
    assert.equal(seen.length, 0, `${name}: One was called`);
  }
});

test("a refusal is never invalid_grant, which the app would read as a dead grant", async () => {
  for (const request of [post({ grant_type: "x" }), post(exchange, { Origin: "https://a.example" }), post({ ...exchange, redirect_uri: "nope" })]) {
    const res = await handle(request, env, upstream([]));
    assert.notEqual(((await res.json()) as { error: string }).error, "invalid_grant");
  }
});

test("not set up yet: 503 and One is not called", async () => {
  const seen: Seen[] = [];
  const res = await handle(post(exchange), { ...env, ONE_CLIENT_SECRET: undefined }, upstream(seen));
  assert.equal(res.status, 503);
  assert.equal(seen.length, 0);
  const health = await handle(new Request("https://broker.example/health"), { ...env, ONE_CLIENT_SECRET: undefined });
  assert.deepEqual(await health.json(), { ok: true, app: "searchable-connect", ready: false });
});

test("One unreachable: 502, and the tokens are kept by the app (not invalid_grant)", async () => {
  const res = await handle(post({ grant_type: "refresh_token", refresh_token: "r" }), env, (async () => { throw new Error("down"); }) as typeof fetch);
  assert.equal(res.status, 502);
  assert.equal(((await res.json()) as { error: string }).error, "temporarily_unavailable");
});

test("the rate limit is asked per address, and a refusal is 429", async () => {
  const keys: string[] = [];
  const limited: Env = { ...env, TOKEN_LIMIT: { limit: async ({ key }) => { keys.push(key); return { success: keys.length < 2 }; } } };
  const seen: Seen[] = [];
  const first = await handle(post(exchange, { "CF-Connecting-IP": "203.0.113.7" }), limited, upstream(seen));
  const second = await handle(post(exchange, { "CF-Connecting-IP": "203.0.113.7" }), limited, upstream(seen));
  assert.equal(first.status, 200);
  assert.equal(second.status, 429);
  assert.deepEqual(keys, ["203.0.113.7", "203.0.113.7"]);
  assert.equal(seen.length, 1);
});

test("cleanForm keeps only the grant's own fields and refuses the rest", () => {
  const ok = cleanForm(new URLSearchParams({ ...exchange, client_id: "x" }), [REDIRECT], "x");
  assert.ok("form" in ok);
  assert.deepEqual([...ok.form.keys()], ["grant_type", "code", "redirect_uri", "code_verifier"]);
  const bad = cleanForm(new URLSearchParams({ ...exchange, client_id: "x", scope: "y" }), [REDIRECT], "x");
  assert.ok("error" in bad);
});

test("the body cap counts bytes and stops reading at the cap, with no Content-Length (audit 6.2 #13)", async () => {
  let pulled = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(c) { pulled++; if (pulled > 1000) { c.close(); return; } c.enqueue(new Uint8Array(4096).fill(97)); },
  });
  assert.equal(await readCapped(endless, 16 * 1024), null);
  assert.ok(pulled <= 6, `stopped early (${pulled} chunks read)`);
  // multi-byte characters count as bytes, not characters
  const wide = new Response("é".repeat(9000)).body;
  assert.equal(await readCapped(wide, 16 * 1024), null, "18,000 bytes in 9,000 characters is over 16 KiB");
  const req = new Request("https://broker.example/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new ReadableStream({ start(c) { for (let i = 0; i < 10; i++) c.enqueue(new Uint8Array(4096).fill(97)); c.close(); } }), duplex: "half" } as RequestInit);
  const seen: Seen[] = [];
  const res = await handle(req, env, upstream(seen));
  assert.equal(res.status, 413);
  assert.equal(seen.length, 0);
});

test("the secret goes only to One's production origin or this computer (audit 6.2 #2)", async () => {
  assert.equal(oneApiOrigin(undefined), "https://api.withone.ai");
  assert.equal(oneApiOrigin("https://api.withone.ai/"), "https://api.withone.ai");
  assert.equal(oneApiOrigin("http://127.0.0.1:8787"), null, "a local One only by test construction");
  assert.equal(oneApiOrigin("http://127.0.0.1:8787", true), "http://127.0.0.1:8787");
  for (const bad of ["https://evil.example", "http://api.withone.ai", "https://api.withone.ai.evil.example", "https://api.withone.ai:8443", "https://u:p@api.withone.ai", "https://api.withone.ai/x"]) {
    assert.equal(oneApiOrigin(bad), null, bad);
  }
  const seen: Seen[] = [];
  const res = await handle(post(exchange), { ...env, ONE_API_URL: "https://evil.example" }, upstream(seen));
  assert.equal(res.status, 503);
  assert.equal(seen.length, 0, "the secret is never sent");
});

test("upstream redirects are refused and only an allowlisted answer comes back (audit 6.2 #2)", async () => {
  let redirect: RequestRedirect | undefined;
  const echo = (async (_i: RequestInfo | URL, init?: RequestInit) => {
    redirect = init?.redirect;
    return new Response(JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 3600, connect_user_id: "cu_1", echoed: String(init?.body), auth: new Headers(init?.headers).get("Authorization") }), { status: 200 });
  }) as typeof fetch;
  const res = await handle(post(exchange), env, echo);
  assert.equal(redirect, "manual", "Workers accepts only follow or manual; a 3xx is checked by hand");
  const body = await res.json() as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ["access_token", "connect_user_id", "expires_in", "refresh_token"]);
  const err = await handle(post(exchange), env, (async (_i: RequestInfo | URL, init?: RequestInit) =>
    new Response(JSON.stringify({ error: "invalid_grant", error_description: "gone", code: "the-code", auth: new Headers(init?.headers).get("Authorization") }), { status: 400 })) as typeof fetch);
  assert.deepEqual(await err.json(), { error: "invalid_grant", error_description: "The sign-in is no longer valid. Sign in again." }, "the broker's own words, never One's text");
  const echo2 = await handle(post(exchange), env, (async () => new Response(JSON.stringify({ error: "invalid_request", error_description: "code=the-code secret=s3cret-value" }), { status: 400 })) as typeof fetch);
  assert.ok(!(await echo2.text()).includes("s3cret-value"), "an echoed value in One's description never comes back");
  const html = await handle(post(exchange), env, (async () => new Response("<html>Server component failed</html>", { status: 500 })) as typeof fetch);
  assert.equal(html.status, 500);
  assert.deepEqual(await html.json(), { error: "server_error", error_description: "One could not answer right now. Try again." });
  const weird = await handle(post(exchange), env, (async () => new Response(JSON.stringify({ hello: 1 }), { status: 200 })) as typeof fetch);
  assert.equal(weird.status, 502);
});

test("a grant named like an inherited property is unsupported, not an exception (audit 2)", async () => {
  for (const g of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    const seen: Seen[] = [];
    const res = await handle(post({ grant_type: g, refresh_token: "x" }), env, upstream(seen));
    assert.equal(res.status, 400, g);
    assert.equal(((await res.json()) as { error: string }).error, "unsupported_grant_type", g);
    assert.equal(seen.length, 0);
  }
});

test("a local One through runtime settings is refused; only test construction allows it (audit 2)", async () => {
  const seen: Seen[] = [];
  const res = await handle(post(exchange), { ...env, ONE_API_URL: "http://127.0.0.1:9" }, upstream(seen));
  assert.equal(res.status, 503);
  assert.equal(seen.length, 0, "the secret is never sent");
  const ok = await handle(post(exchange), { ...env, ONE_API_URL: "http://127.0.0.1:9" }, upstream(seen), { allowLocalOne: true });
  assert.equal(ok.status, 200);
});

test("answers say whether One was called (audit 2): refused before, upstream after", async () => {
  const pre = [
    await handle(post({ grant_type: "password" }), env, upstream([])),
    await handle(post(exchange), { ...env, ONE_CLIENT_SECRET: undefined }, upstream([])),
  ];
  for (const r of pre) assert.equal(r.headers.get("X-Searchable-Broker"), "refused");
  const after = [
    await handle(post(exchange), env, upstream([])),
    await handle(post(exchange), env, upstream([], 503, { error: "temporarily_unavailable" })),
    await handle(post(exchange), env, upstream([], 400, { error: "invalid_grant" })),
    await handle(post(exchange), env, (async () => { throw new Error("down"); }) as typeof fetch),
  ];
  for (const r of after) assert.equal(r.headers.get("X-Searchable-Broker"), "upstream", String(r.status));
});

test("a 3xx from upstream is never forwarded and reads as a lost answer (audit 3, live bug)", async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    const res = await handle(post({ grant_type: "refresh_token", refresh_token: "old" }), env, (async () =>
      new Response(null, { status, headers: { Location: "https://elsewhere.example/oauth/token" } })) as typeof fetch);
    assert.equal(res.status, 502, String(status));
    assert.equal(res.headers.get("X-Searchable-Broker"), "upstream", "the request reached One, so the app keeps its pending mark");
    assert.equal(res.headers.get("Location"), null);
  }
});

test("each upstream answer is labeled definitive or unclear (audit 3 Medium 2)", async () => {
  const label = async (status: number, body: string): Promise<[number, string | null, string | null]> => {
    const r = await handle(post({ grant_type: "refresh_token", refresh_token: "old" }), env, (async () => new Response(body, { status })) as typeof fetch);
    return [r.status, r.headers.get("X-Searchable-One-Answer"), r.headers.get("X-Searchable-Broker")];
  };
  assert.deepEqual(await label(200, JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 1 })), [200, "token", "upstream"]);
  assert.deepEqual(await label(400, JSON.stringify({ error: "invalid_grant" })), [400, "oauth-error", "upstream"]);
  assert.deepEqual(await label(400, JSON.stringify({ error: "invalid_request" })), [400, "oauth-error", "upstream"]);
  assert.deepEqual(await label(401, JSON.stringify({ error: "invalid_client" })), [401, "oauth-error", "upstream"]);
  for (const [status, body] of [[400, "<html>gateway</html>"], [400, JSON.stringify({ error: "made_up" })], [408, JSON.stringify({ error: "invalid_request" })], [429, JSON.stringify({ error: "temporarily_unavailable" })], [403, JSON.stringify({ error: "access_denied" })], [500, JSON.stringify({ error: "server_error" })], [503, ""]] as const) {
    const [, answer, stage] = await label(status, body);
    assert.equal(answer, "unclear", `${status} ${body}`);
    assert.equal(stage, "upstream");
  }
  const refused = await handle(post({ grant_type: "nope" }), env, upstream([]));
  assert.equal(refused.headers.get("X-Searchable-Broker"), "refused");
  assert.equal(refused.headers.get("X-Searchable-One-Answer"), null, "nothing was sent, so there is no answer to label");
});

test("transient OAuth errors stay unclear at every status; only refused-before-spending errors are definitive (audit 4)", async () => {
  const label = async (status: number, error: string) => {
    const r = await handle(post({ grant_type: "refresh_token", refresh_token: "old" }), env, (async () => new Response(JSON.stringify({ error }), { status })) as typeof fetch);
    return r.headers.get("X-Searchable-One-Answer");
  };
  for (const status of [400, 401, 403, 429, 500, 503]) {
    for (const error of ["server_error", "temporarily_unavailable", "access_denied"]) assert.equal(await label(status, error), "unclear", `${status} ${error}`);
  }
  for (const error of ["invalid_grant", "invalid_request", "invalid_client", "unauthorized_client", "unsupported_grant_type", "invalid_scope"]) {
    assert.equal(await label(400, error), "oauth-error", error);
  }
});

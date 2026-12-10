// Searchable Connect broker.
//
// A Searchable fork signs people in with One on Searchable's own Connect app by
// default, so nobody who forks it has to make one first. A fork cannot carry a
// client secret, so the secret lives here and nowhere else. This Worker does one
// thing: it takes the two token requests the fork's local server would send to
// One (the code exchange after sign-in, and the hourly refresh), adds the
// Connect app's client id and secret, and passes One's answer back unchanged.
//
// What it never does: it holds no tokens, stores nothing, logs no bodies, and
// no read or any other call on a grant passes through it. Those go from the
// person's computer straight to One on their own access token.
//
// A fork that sets its own Connect app (ONE_CLIENT_ID and the rest, or
// `pnpm connect`) does not use this at all.

export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  /** The Connect app's client id. Public. */
  ONE_CLIENT_ID?: string;
  /** The Connect app's client secret. A Worker secret, set with `wrangler secret put`. */
  ONE_CLIENT_SECRET?: string;
  /** One's API origin. Production when unset. */
  ONE_API_URL?: string;
  /** The redirect addresses registered on the Connect app, comma separated. */
  ALLOWED_REDIRECT_URIS?: string;
  TOKEN_LIMIT?: RateLimit;
}

const DEFAULT_ONE_API_URL = "https://api.withone.ai";
const MAX_BODY_BYTES = 16 * 1024;

/**
 * `X-Searchable-Broker` says where an answer came from (audit 2): `refused` when the broker turned the
 * request down before sending anything to One (nothing was spent), `upstream` once the request went
 * to One (a refresh token may have been spent, whatever the status).
 */
export const STAGE_HEADER = "X-Searchable-Broker";
/**
 * `X-Searchable-One-Answer` (audit 3) says what One's answer was, on every upstream answer:
 *   `token`        a token answer,
 *   `oauth-error`  a definitive OAuth error from One: status 400 or 401 with a readable OAuth error body
 *                  naming a known error (invalid_grant, invalid_request, ...). The refresh token was not spent.
 *   `unclear`      anything else after dispatch: a 5xx, a 408 or 429, a body that is not One's OAuth error
 *                  (a gateway's page), a redirect, no answer. Whether the token was spent is unknown.
 * The app clears its "refresh outcome unknown" mark only on `refused` (stage) or `oauth-error`.
 */
export const ANSWER_HEADER = "X-Searchable-One-Answer";
export type OneAnswer = "token" | "oauth-error" | "unclear";
const json = (status: number, body: unknown, stage: "refused" | "upstream" = "refused", answer?: OneAnswer): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", [STAGE_HEADER]: stage, ...(answer ? { [ANSWER_HEADER]: answer } : {}) },
  });

/** An OAuth-shaped refusal made before One was called. Never `invalid_grant`: the app reads that as "this person's grant is dead". */
const refuse = (status: number, error: string, description: string): Response => json(status, { error, error_description: description });
/** A failure after the request went to One: the outcome is unknown to the caller. */
const lost = (description: string): Response => json(502, { error: "temporarily_unavailable", error_description: description }, "upstream", "unclear");

const allowedRedirects = (env: Env): string[] =>
  (env.ALLOWED_REDIRECT_URIS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** The fields each grant may carry. `client_id` is allowed only when it is the Worker's own (some clients send it). */
const FIELDS = new Map<string, { required: string[]; optional: string[] }>([
  ["authorization_code", { required: ["grant_type", "code", "redirect_uri", "code_verifier"], optional: ["client_id"] }],
  ["refresh_token", { required: ["grant_type", "refresh_token"], optional: ["client_id"] }],
]);

/**
 * The form One gets: only the fields the grant uses. A field the grant does not use, a field
 * sent twice, or a client_id that is not this Worker's is refused (audit 6.2 #12), never
 * dropped quietly. Returns why the request is refused, or the clean form.
 */
export function cleanForm(raw: URLSearchParams, redirects: string[], clientId?: string): { form: URLSearchParams } | { error: string; description: string } {
  const names = [...raw.keys()];
  const grant = raw.getAll("grant_type").length === 1 ? raw.get("grant_type") : null;
  // a Map, so a grant named like an inherited property ("constructor", "__proto__") is simply unknown (audit 2 Low)
  const spec = grant ? FIELDS.get(grant) : undefined;
  if (!spec) return { error: "unsupported_grant_type", description: "Only the code exchange and the refresh are served here." };
  const seen = new Set<string>();
  for (const n of names) {
    if (seen.has(n)) return { error: "invalid_request", description: `${n} is sent more than once.` };
    seen.add(n);
    if (!spec.required.includes(n) && !spec.optional.includes(n)) return { error: "invalid_request", description: `${n} is not a field of this grant.` };
  }
  for (const n of spec.required) if (!raw.get(n)) return { error: "invalid_request", description: grant === "authorization_code" ? "A code, its redirect address and its verifier are all needed." : "A refresh token is needed." };
  if (seen.has("client_id") && (!clientId || raw.get("client_id") !== clientId)) return { error: "invalid_client", description: "That client is not this broker's." };
  if (grant === "authorization_code" && !redirects.includes(raw.get("redirect_uri")!)) return { error: "invalid_request", description: "That redirect address is not one of Searchable's." };
  return { form: new URLSearchParams(spec.required.map((n): [string, string] => [n, raw.get(n)!])) };
}

/**
 * The body as text, read in chunks and stopped the moment it passes `max` bytes (audit 6.2 #13):
 * a body with no Content-Length, or a false one, can never be buffered whole. Null when too large.
 */
export async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<string | null> {
  if (!body) return "";
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}

const basic = (id: string, secret: string): string => `Basic ${btoa(`${id}:${secret}`)}`;

/** Only tests construct these. The deployed Worker never passes them, so no setting can point it elsewhere. */
export interface TestTransport {
  /** Allow a plain-http One on this computer (an in-memory or local stub). */
  allowLocalOne?: boolean;
}

export async function handle(request: Request, env: Env, upstream: typeof fetch = fetch, testing: TestTransport = {}): Promise<Response> {
  const url = new URL(request.url);
  const ready = Boolean(env.ONE_CLIENT_ID && env.ONE_CLIENT_SECRET);

  if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
    return json(200, { ok: true, app: "searchable-connect", ready });
  }
  if (url.pathname !== "/oauth/token") return refuse(404, "not_found", "Nothing here.");
  if (request.method !== "POST") return refuse(405, "invalid_request", "POST only.");

  // The caller is Searchable's local server, never a web page. A browser sends Origin on a cross-site POST.
  if (request.headers.get("Origin")) return refuse(403, "invalid_request", "Not for web pages.");
  if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) {
    return refuse(415, "invalid_request", "A form body is needed.");
  }
  if (Number(request.headers.get("Content-Length") ?? "0") > MAX_BODY_BYTES) return refuse(413, "invalid_request", "Too large.");

  if (env.TOKEN_LIMIT) {
    const key = request.headers.get("CF-Connecting-IP") ?? "unknown";
    const { success } = await env.TOKEN_LIMIT.limit({ key });
    if (!success) return refuse(429, "temporarily_unavailable", "Too many sign-in requests from this address. Try again in a minute.");
  }

  const text = await readCapped(request.body, MAX_BODY_BYTES);
  if (text === null) return refuse(413, "invalid_request", "Too large.");
  const cleaned = cleanForm(new URLSearchParams(text), allowedRedirects(env), env.ONE_CLIENT_ID);
  if ("error" in cleaned) return refuse(400, cleaned.error, cleaned.description);

  if (!ready) return refuse(503, "temporarily_unavailable", "Searchable's sign-in is not set up yet.");

  // The secret goes to One's production origin only; plain http on this computer is for `wrangler dev`.
  const api = oneApiOrigin(env.ONE_API_URL, !!testing.allowLocalOne);
  if (!api) return refuse(503, "temporarily_unavailable", "Searchable's sign-in is not set up right.");
  let answer: Response;
  try {
    answer = await upstream(`${api}/oauth/token`, {
      method: "POST",
      headers: {
        Authorization: basic(env.ONE_CLIENT_ID!, env.ONE_CLIENT_SECRET!),
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: cleaned.form.toString(),
      // Never follow a redirect: it would carry the Basic header somewhere else. Workers fetch accepts
      // only "follow" or "manual" ("error" throws before anything is sent), so "manual" and the 3xx
      // check below.
      redirect: "manual",
    });
  } catch {
    return lost("One could not be reached.");
  }
  // A 3xx went to One and came back as a redirect: whether a refresh token was spent is unknown, so
  // it is reported as a lost answer (the app keeps its pending mark) and never forwarded.
  if (answer.status >= 300 && answer.status < 400) {
    await answer.body?.cancel().catch(() => {});
    return lost("One answered with a redirect.");
  }
  return passBack(answer);
}

/**
 * One's origin: production only. Plain http on this computer only when a test constructs the
 * handler with `allowLocalOne` (audit 2: no runtime setting can send the secret elsewhere). Null otherwise.
 */
export function oneApiOrigin(value: string | undefined, allowLocal = false): string | null {
  if (!value) return DEFAULT_ONE_API_URL;
  let u: URL;
  try { u = new URL(value); } catch { return null; }
  const local = allowLocal && u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  const prod = u.protocol === "https:" && u.hostname === new URL(DEFAULT_ONE_API_URL).hostname && !u.port;
  if (!(local || prod) || u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return null;
  return u.origin;
}

const MAX_ANSWER_BYTES = 64 * 1024;
/** The OAuth errors passed back, each with the broker's own fixed description. */
const OWN_WORDS = new Map<string, string>([
  ["invalid_grant", "The sign-in is no longer valid. Sign in again."],
  ["invalid_request", "One did not accept the request."],
  ["invalid_client", "One did not accept Searchable's app."],
  ["unauthorized_client", "One did not accept Searchable's app."],
  ["unsupported_grant_type", "Only the code exchange and the refresh are served here."],
  ["invalid_scope", "One did not accept the request."],
  ["access_denied", "One did not accept the request."],
  ["temporarily_unavailable", "One could not answer right now. Try again."],
  ["server_error", "One could not answer right now. Try again."],
]);
const OAUTH_ERROR = /^[a-z_]{1,64}$/;
/**
 * The OAuth errors that prove the token endpoint refused the request before it could spend a refresh token
 * (audit 4): a bad grant, request, client or scope. Only these, at 400 or 401, are labeled `oauth-error`.
 * `server_error`, `temporarily_unavailable` and `access_denied` stay `unclear` at every status: they do not
 * say whether a rotation already happened.
 */
export const REFUSED_BEFORE_SPENDING = new Set(["invalid_grant", "invalid_request", "invalid_client", "unauthorized_client", "unsupported_grant_type", "invalid_scope"]);

/**
 * One's answer in an allowlisted shape only (audit 6.2 #2): a token answer keeps the fields the
 * app reads, an error keeps `error` and a short description. Nothing else One (or anything in
 * front of it) put in the body comes back, so an upstream that echoed the request could not
 * hand the secret or the code to the caller.
 */
export async function passBack(answer: Response): Promise<Response> {
  const text = await readCapped(answer.body, MAX_ANSWER_BYTES);
  let body: Record<string, unknown> | null = null;
  try { const j = text === null ? null : JSON.parse(text); body = j && typeof j === "object" && !Array.isArray(j) ? j : null; } catch { body = null; }
  if (answer.status === 200) {
    const ok = body && typeof body.access_token === "string" && typeof body.refresh_token === "string" && typeof body.expires_in === "number";
    if (!ok) return lost("One's answer was not a token answer.");
    const out: Record<string, unknown> = { access_token: body!.access_token, refresh_token: body!.refresh_token, expires_in: body!.expires_in };
    if (typeof body!.token_type === "string") out.token_type = body!.token_type;
    if (typeof body!.scope === "string") out.scope = body!.scope;
    if (typeof body!.connect_user_id === "string" && /^cu_[A-Za-z0-9_-]{1,100}$/.test(body!.connect_user_id)) out.connect_user_id = body!.connect_user_id;
    return json(200, out, "upstream", "token");
  }
  const status = answer.status >= 400 && answer.status <= 599 ? answer.status : 502;
  const known = typeof body?.error === "string" && OAUTH_ERROR.test(body.error) && OWN_WORDS.has(body.error);
  const error = known ? (body!.error as string) : status >= 500 ? "server_error" : "invalid_request";
  // definitive only when One itself answered with an OAuth error, at the statuses OAuth uses for one (audit 3 Medium 2)
  const definitive = known && REFUSED_BEFORE_SPENDING.has(error) && (status === 400 || status === 401);
  // the broker's own words for each error, never One's text (audit 2: an echoed value could ride in it)
  return json(status, { error, error_description: OWN_WORDS.get(error)! }, "upstream", definitive ? "oauth-error" : "unclear");
}


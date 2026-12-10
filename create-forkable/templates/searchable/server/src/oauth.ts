// The OAuth 2.1 authorization server for the CLI, scripts and MCP clients (SPEC 4.9,
// 16.2). Clients, pending requests, codes and tokens live in Postgres; every secret
// is stored as SHA-256 and compared in constant time. Sign in with One (or the Acme
// sample) is the only login step behind /authorize.
//
// From @hono/mcp we use the request validation pieces: authorizeHandler (client,
// redirect URI incl. RFC 8252 loopback ports, S256, scope), tokenHandler (PKCE
// check, grant dispatch) and clientRegistrationHandler (RFC 7591). We replace three
// parts on purpose:
//   - client authentication: @hono/mcp compares client_secret in plain text against
//     getClient(), which would mean storing secrets; ours compares SHA-256 hashes.
//     Public clients (token_endpoint_auth_method "none") pass with no secret.
//   - /revoke: @hono/mcp reads only a JSON body; RFC 7009 clients send a form.
//   - metadata: @hono/mcp advertises only client_secret_post; we add "none".
// Rate limits are off (local server on 127.0.0.1; hono-rate-limiter is not installed).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { and, eq, isNull, sql } from "drizzle-orm";
import { authorizeHandler, clientRegistrationHandler, tokenHandler } from "@hono/mcp/auth";
import { InvalidClientError, InvalidClientMetadataError, InvalidGrantError, InvalidRequestError, InvalidScopeError, InvalidTargetError, OAuthError, ServerError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { dbSchema, type Db } from "@searchable/core";
import type { AppEnv, Deps, UserRow } from "./deps.js";
import { consentPage, messagePage } from "./oauth-pages.js";
import { bootstrapSample, SAMPLE_USER } from "./sample.js";
import { API_LIMIT, takeCall, tooMany } from "./rate-limit.js";
import { bindSid, isSecure, retirementWaiting, sidKey, signedInUser } from "./session.js";
import { isInternalBearer, podOwner } from "./pod.js";
import { connectModeOf } from "./config.js";
import { markerLive } from "./default-connect.js";
import { assertSignInHolds, inTxRetry, lockAccount, signInGeneration, SignInChanged, type SignInSnapshot } from "./signin-generation.js";

const { oauthClients, oauthPending, oauthCodes, oauthTokens, users, connectUsers } = dbSchema;

export const SCOPES = ["search:read", "search:ask", "sources:write", "account:read"] as const;
export type Scope = (typeof SCOPES)[number];
/** CONTRACT 6.3: MCP clients get read + ask unless they ask for more; the CLI asks for all four. */
export const MCP_DEFAULT_SCOPES: Scope[] = ["search:read", "search:ask"];
/** Scopes that never change anything (E-06). */
export const READ_SCOPES: Scope[] = ["search:read", "search:ask", "account:read"];
export const PENDING_COOKIE = "search_oauth_pending";

const PENDING_TTL = 10 * 60_000;
const CODE_TTL = 60_000;
// SEARCHABLE_OAUTH_ACCESS_TTL_S only shortens it for the refresh stress test.
const ACCESS_TTL = Number(process.env.SEARCHABLE_OAUTH_ACCESS_TTL_S || 3600) * 1000;
const REFRESH_TTL = 30 * 24 * 60 * 60_000;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** The sign-in a code starts, named by the code itself, so a second use of the code can end it (E-51). */
const codeFamily = (code: string) => `fam_c${sha256(`family:${code}`).slice(0, 24)}`;
const localId = (prefix: string) => `${prefix}_${randomBytes(12).toString("hex")}`;
const token = (prefix: string) => `${prefix}${randomBytes(32).toString("base64url")}`;
function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

// ---------- resources (RFC 8707) ----------

/** The origins this server answers as: SEARCHABLE_PUBLIC_URL plus the loopback aliases of its port. */
export function origins(deps: Deps): string[] {
  const pub = new URL(deps.env.PUBLIC_URL).origin;
  return [...new Set([pub, `http://localhost:${deps.env.PORT}`, `http://127.0.0.1:${deps.env.PORT}`])];
}

/** "mcp" | "api" | "root" for a resource URL this server owns, else null. */
export function resourceKind(deps: Deps, resource: string | null | undefined): "mcp" | "api" | "root" | null {
  if (!resource) return "root";
  let u: URL;
  try { u = new URL(resource); } catch { return null; }
  if (!origins(deps).includes(u.origin)) return null;
  const p = u.pathname.replace(/\/+$/, "");
  if (p === "") return "root";
  if (p === "/mcp") return "mcp";
  if (p === "/api/v1") return "api";
  return null;
}

/** The base for metadata: the request's own origin when it is one of ours (so a client on 127.0.0.1 sees 127.0.0.1), else SEARCHABLE_PUBLIC_URL. */
export function baseFor(deps: Deps, c: Context): string {
  const o = new URL(c.req.url).origin;
  const host = c.req.header("host");
  const viaHost = host ? `${new URL(c.req.url).protocol}//${host}` : o;
  if (origins(deps).includes(viaHost)) return viaHost;
  return new URL(deps.env.PUBLIC_URL).origin;
}

// ---------- the provider over Postgres ----------

type ClientRow = typeof oauthClients.$inferSelect;

function clientInfo(r: ClientRow): OAuthClientInformationFull {
  // Never the secret: @hono/mcp's own client check is not used, ours compares hashes.
  return {
    ...(r.metadata as Record<string, unknown>),
    client_id: r.clientId,
    client_name: r.clientName,
    redirect_uris: r.redirectUris,
    token_endpoint_auth_method: r.tokenEndpointAuthMethod,
    grant_types: r.grantTypes,
    scope: r.scope ?? SCOPES.join(" "),
    client_id_issued_at: Math.floor(r.createdAt.getTime() / 1000),
  } as OAuthClientInformationFull;
}

function redirectAllowed(uri: string): boolean {
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash) return false;
  if (u.protocol === "https:") return true;
  if (u.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  // native app schemes (RFC 8252 7.1), e.g. cursor://, vscode://
  return /^[a-z][a-z0-9+.-]*\.[a-z0-9+.-]+:$|^(cursor|vscode|vscode-insiders|claude):$/i.test(u.protocol);
}

export interface IssuedTokens extends OAuthTokens { refresh_token: string }

/**
 * Refresh grace (SPEC 16.5). Several local processes (agent bridges, the CLI) share
 * one token file. They take a file lock before refreshing, but a process can die, or
 * time out on a hung request, after this server rotated the refresh token and before
 * the new pair reached the file. Then the next process presents the old token again.
 * Within ROTATION_GRACE_MS of its rotation, from the same client, while the pair it
 * was rotated into has not itself been used or revoked, the server answers that same
 * pair again instead of calling it theft. The pair is kept only in this process's
 * memory for the window (never on disk), so after a restart or after the window every
 * second use of a rotated token still revokes the whole sign-in.
 */
export const ROTATION_GRACE_MS = 30_000;
const recentRotations = new Map<string, { clientId: string; at: number; successor: string; issued: IssuedTokens }>();
function rememberRotation(oldHash: string, entry: { clientId: string; successor: string; issued: IssuedTokens }): void {
  const now = Date.now();
  for (const [k, v] of recentRotations) if (now - v.at > ROTATION_GRACE_MS) recentRotations.delete(k);
  recentRotations.set(oldHash, { ...entry, at: now });
}

/** At most this many self-registered apps that never got a token (E-36). */
export const MAX_UNUSED_CLIENTS = Number(process.env.SEARCHABLE_MAX_UNUSED_CLIENTS ?? 200);
/** A self-registered app that never got a token is removed after this long. */
export const UNUSED_CLIENT_TTL_MS = 24 * 60 * 60_000;
/** /register calls a minute, for the whole server. */
export const REGISTER_LIMIT = { perMinute: Number(process.env.SEARCHABLE_REGISTER_PER_MINUTE ?? 10), burst: Number(process.env.SEARCHABLE_REGISTER_PER_MINUTE ?? 10) };

/** Removes self-registered apps that never got a token within a day (agent clients, agc_, are the server's own). */
export async function pruneClients(db: Db): Promise<number> {
  const cutoff = new Date(Date.now() - UNUSED_CLIENT_TTL_MS);
  const r = await db.execute(sql`delete from oauth_clients c where left(c.client_id, 4) <> 'agc_' and c.last_used_at is null and c.created_at < ${cutoff}
    and not exists (select 1 from oauth_tokens t where t.client_id = c.client_id)
    and not exists (select 1 from oauth_codes k where k.client_id = c.client_id)
    and not exists (select 1 from oauth_pending p where p.client_id = c.client_id and p.expires_at > now())`);
  return r.rowCount ?? 0;
}

async function insertClient(db: Db, full: OAuthClientInformationFull, o: { dcr: boolean; metadata?: Record<string, unknown> }): Promise<OAuthClientInformationFull> {
  if (!full.client_id) throw new ServerError("No client id");
  const uris = (full.redirect_uris ?? []).map(String);
  if (!uris.length) throw new InvalidClientMetadataError("redirect_uris is required.");
  const bad = uris.find((u) => !redirectAllowed(u));
  if (bad) throw new InvalidClientMetadataError(`redirect_uri ${bad} is not allowed: use https, a loopback http address, or an app scheme.`);
  const method = full.token_endpoint_auth_method ?? "client_secret_post";
  if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) throw new InvalidClientMetadataError(`token_endpoint_auth_method ${method} is not supported.`);
  const grants = full.grant_types?.length ? full.grant_types : ["authorization_code", "refresh_token"];
  if (grants.some((g) => g !== "authorization_code" && g !== "refresh_token")) throw new InvalidClientMetadataError("Only authorization_code and refresh_token grants are supported.");
  const asked = (full.scope ?? "").split(/\s+/).filter(Boolean);
  const unknown = asked.find((s) => !(SCOPES as readonly string[]).includes(s));
  if (unknown) throw new InvalidClientMetadataError(`Unknown scope ${unknown}.`);
  // E-06: an app that names no scope may read and ask; changing sources must be asked for by name
  const scope = (asked.length ? asked : [...READ_SCOPES]).join(" ");
  const name = String(full.client_name ?? "").trim().slice(0, 80) || "Unnamed client";
  const { client_secret, client_secret_expires_at: _e, client_id, client_id_issued_at: _i, client_name: _n, redirect_uris: _r, token_endpoint_auth_method: _m, grant_types: _g, scope: _s, ...rest } = full;
  await db.insert(oauthClients).values({
    clientId: client_id, clientSecretHash: method === "none" || !client_secret ? null : sha256(client_secret),
    clientName: name, redirectUris: uris, tokenEndpointAuthMethod: method, grantTypes: grants, scope,
    metadata: { ...(o.dcr ? { response_types: (rest as Record<string, unknown>).response_types } : rest), ...(o.metadata ?? {}), ...(o.dcr ? { dcr: true } : {}) } as Record<string, unknown>,
  });
  // The secret goes back once, in this response, and is never stored in the clear.
  return { ...full, client_name: name, redirect_uris: uris, token_endpoint_auth_method: method, grant_types: grants, scope, ...(method === "none" ? { client_secret: undefined, client_secret_expires_at: undefined } : {}) } as OAuthClientInformationFull;
}

export class PgOAuthProvider implements OAuthServerProvider {
  constructor(private deps: Deps) {}
  get db(): Db { return this.deps.db; }

  get clientsStore() {
    const db = this.db;
    return {
      async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
        const [r] = await db.select().from(oauthClients).where(eq(oauthClients.clientId, clientId)).limit(1);
        return r ? clientInfo(r) : undefined;
      },
      /** RFC 7591 registration from /register: limited (E-36) and stripped of metadata a client could use to pose as something else (E-52). */
      async registerClient(info: Omit<OAuthClientInformationFull, "client_id" | "client_id_issued_at">): Promise<OAuthClientInformationFull> {
        await pruneClients(db);
        const [{ n } = { n: 0 }] = (await db.execute(sql`select count(*)::int as n from oauth_clients c where left(c.client_id, 4) <> 'agc_' and c.last_used_at is null and not exists (select 1 from oauth_tokens t where t.client_id = c.client_id)`)).rows as { n: number }[];
        if (n >= MAX_UNUSED_CLIENTS) throw new InvalidClientMetadataError(`Too many apps are registered and not used yet (${n}). Wait a day, or remove apps in Settings, Agents.`);
        // keep only what the flow reads; software_id, logo_uri, tos_uri and the rest are never stored
        const { response_types, client_uri: _c, software_id: _s, software_version: _v, logo_uri: _l, tos_uri: _t, policy_uri: _p, contacts: _ct, jwks_uri: _j, jwks: _jk, ...known } = info as OAuthClientInformationFull & Record<string, unknown>;
        void _c; void _s; void _v; void _l; void _t; void _p; void _ct; void _j; void _jk;
        const pick = { client_id: known.client_id, client_secret: known.client_secret, client_secret_expires_at: known.client_secret_expires_at, client_id_issued_at: known.client_id_issued_at, client_name: known.client_name, redirect_uris: known.redirect_uris, token_endpoint_auth_method: known.token_endpoint_auth_method, grant_types: known.grant_types, scope: known.scope, ...(response_types ? { response_types } : {}) };
        return insertClient(db, pick as OAuthClientInformationFull, { dcr: true });
      },
    };
  }

  /** GET /authorize after @hono/mcp validated it: a pending row, the pending cookie, our consent page. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: unknown): Promise<void> {
    const c = res as Context<AppEnv>;
    const kind = resourceKind(this.deps, params.resource?.href);
    if (!kind) throw new InvalidTargetError("Unknown resource for this server.");
    const allowed = (client.scope ?? READ_SCOPES.join(" ")).split(" ");
    // E-06: an app that asks for nothing gets reading; changing sources must be asked for by name
    let scopes = params.scopes?.length ? params.scopes : kind === "mcp" ? MCP_DEFAULT_SCOPES : [...READ_SCOPES];
    scopes = scopes.filter((s) => (SCOPES as readonly string[]).includes(s));
    if (!params.scopes?.length) scopes = scopes.filter((s) => allowed.includes(s));
    if (!scopes.length) throw new InvalidScopeError("No scope this server knows.");
    const id = localId("oap");
    await this.db.insert(oauthPending).values({
      id, clientId: client.client_id, redirectUri: params.redirectUri, state: params.state ?? null, codeChallenge: params.codeChallenge,
      codeChallengeMethod: "S256", scopes, resource: params.resource?.href ?? null, expiresAt: new Date(Date.now() + PENDING_TTL),
      // audit 2 H1: only the browser session that saw this page can act on it
      viewerSid: c.get("sid") ? sidKey(c.get("sid")) : null,
    });
    setCookie(c, PENDING_COOKIE, id, { httpOnly: true, sameSite: "Lax", secure: isSecure(c), path: "/", maxAge: PENDING_TTL / 1000 });
    c.res = c.html(await renderConsent(this.deps, c, id));
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    const [r] = await this.db.select().from(oauthCodes).where(eq(oauthCodes.codeHash, sha256(code))).limit(1);
    if (!r || r.clientId !== client.client_id) throw new InvalidGrantError("Unknown or expired code.");
    return r.codeChallenge;
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string, _verifier?: string, redirectUri?: string, resource?: URL): Promise<OAuthTokens> {
    // single use: the update wins once
    const [r] = await this.db.update(oauthCodes).set({ usedAt: new Date() })
      .where(and(eq(oauthCodes.codeHash, sha256(code)), isNull(oauthCodes.usedAt), sql`${oauthCodes.expiresAt} > now()`)).returning();
    if (!r) {
      // E-51: a code used twice means someone else may hold it; end what the first use issued
      const [used] = await this.db.select({ usedAt: oauthCodes.usedAt }).from(oauthCodes).where(eq(oauthCodes.codeHash, sha256(code))).limit(1);
      if (used?.usedAt) await this.db.update(oauthTokens).set({ revokedAt: new Date() }).where(and(eq(oauthTokens.familyId, codeFamily(code)), isNull(oauthTokens.revokedAt)));
      throw new InvalidGrantError(used?.usedAt ? "This code was already used; every token it gave is revoked. Sign in again." : "Unknown, used or expired code.");
    }
    // H4: a code made before the account's sign-in ended (disconnect, or One ended it) never issues anything
    if (r.generation !== await signInGeneration(this.db, r.userId)) throw new InvalidGrantError("This sign-in ended before the code was used. Sign in again.");
    if (r.clientId !== client.client_id) throw new InvalidGrantError("The code was issued to another client.");
    if (redirectUri !== undefined && redirectUri !== r.redirectUri) throw new InvalidGrantError("redirect_uri does not match the authorization request.");
    if (resource && r.resource && resource.href !== r.resource) throw new InvalidTargetError("resource does not match the authorization request.");
    await this.touchClient(client.client_id);
    return this.issue(client.client_id, r.userId, r.scopes, r.resource, codeFamily(code), this.db, r.generation);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    const hash = sha256(refreshToken);
    // audit 3 Medium 1: the account row is locked BEFORE the token row, the order retirement uses, and a
    // deadlock victim runs the whole rotation again
    const [owner] = await this.db.select({ userId: oauthTokens.userId }).from(oauthTokens).where(and(eq(oauthTokens.tokenHash, hash), eq(oauthTokens.kind, "refresh"))).limit(1);
    if (!owner) throw new InvalidGrantError("Unknown refresh token.");
    const out = await inTxRetry(this.db, async (tx) => {
      // H4: the account's row is locked for the rotation, so an end of the sign-in cannot slip between check and insert
      const current = await lockAccount(tx, owner.userId);
      const found = await tx.execute(sql`select * from oauth_tokens where token_hash = ${hash} and kind = 'refresh' for update`);
      const r = found.rows[0] as { client_id: string; user_id: string; family_id: string; scopes: string[]; resource: string | null; generation: number; expires_at: Date; revoked_at: Date | null; replaced_by: string | null } | undefined;
      if (!r || r.user_id !== owner.userId) return { error: new InvalidGrantError("Unknown refresh token.") };
      if (current === null || Number(r.generation) !== current) {
        recentRotations.delete(hash);
        return { error: new InvalidGrantError("This sign-in ended. Sign in again.") };
      }
      if (r.client_id !== client.client_id) return { error: new InvalidGrantError("The refresh token belongs to another client.") };
      if (r.replaced_by) {
        const g = recentRotations.get(hash);
        if (g && g.clientId === client.client_id && g.successor === r.replaced_by && Date.now() - g.at <= ROTATION_GRACE_MS) {
          const next = await tx.execute(sql`select replaced_by, revoked_at from oauth_tokens where token_hash = ${g.successor} and kind = 'refresh' for update`);
          const s = next.rows[0] as { replaced_by: string | null; revoked_at: Date | null } | undefined;
          if (s && !s.replaced_by && !s.revoked_at) return { tokens: g.issued };
        }
      }
      if (r.replaced_by || r.revoked_at) {
        recentRotations.delete(hash);
        // Reuse of a rotated (or revoked) refresh token: someone else may hold it. Kill the family.
        await tx.update(oauthTokens).set({ revokedAt: new Date() }).where(and(eq(oauthTokens.familyId, r.family_id), isNull(oauthTokens.revokedAt)));
        return { error: new InvalidGrantError(r.replaced_by ? "Refresh token reuse detected; every token of this sign-in is revoked. Sign in again." : "Refresh token revoked.") };
      }
      if (new Date(r.expires_at).getTime() <= Date.now()) return { error: new InvalidGrantError("Refresh token expired. Sign in again.") };
      const want = scopes?.length ? scopes : r.scopes;
      if (want.some((s) => !r.scopes.includes(s))) return { error: new InvalidScopeError("A refresh cannot widen the scopes.") };
      if (resource && r.resource && resource.href !== r.resource) return { error: new InvalidTargetError("resource does not match the original grant.") };
      const issued = await this.issue(client.client_id, r.user_id, want, r.resource, r.family_id, tx as unknown as Db, Number(r.generation));
      const successor = sha256(issued.refresh_token);
      await tx.update(oauthTokens).set({ replacedBy: successor, revokedAt: new Date(), lastUsedAt: new Date() }).where(eq(oauthTokens.tokenHash, hash));
      // remembered before commit, so a second request waiting on this row's lock finds it
      rememberRotation(hash, { clientId: client.client_id, successor, issued });
      return { tokens: issued };
    });
    if ("error" in out) throw out.error;
    await this.touchClient(client.client_id);
    // tests only (cli/scripts/stress-refresh.ts): a slow answer after the rotation committed
    const slow = Number(process.env.SEARCHABLE_TEST_TOKEN_DELAY_MS ?? 0);
    if (slow > 0) await new Promise((r) => setTimeout(r, slow * (0.5 + Math.random() * 0.5)));
    return out.tokens!;
  }

  async verifyAccessToken(accessToken: string): Promise<AuthInfo> {
    const hash = sha256(accessToken);
    const [r] = await this.db.select().from(oauthTokens).where(and(eq(oauthTokens.tokenHash, hash), eq(oauthTokens.kind, "access"))).limit(1);
    if (!r || !sameHash(r.tokenHash, hash)) throw new TokenProblem("unauthorized", "Unknown access token. Sign in again: `pnpm run searchable login` in the Searchable folder, or run OAuth again.");
    if (r.revokedAt) throw new TokenProblem("unauthorized", "This token was revoked. Sign in again.");
    // H4: a token of an ended generation is dead even if a revoke never reached its row
    if (r.generation !== await signInGeneration(this.db, r.userId)) throw new TokenProblem("unauthorized", "This sign-in ended. Sign in again.");
    if (r.expiresAt.getTime() <= Date.now()) throw new TokenProblem("token_expired", "The access token expired. Use the refresh token at /token, or sign in again with `pnpm run searchable login`.");
    if (!r.lastUsedAt || Date.now() - r.lastUsedAt.getTime() > 60_000) {
      await this.db.update(oauthTokens).set({ lastUsedAt: new Date() }).where(eq(oauthTokens.tokenHash, hash));
      await this.touchClient(r.clientId);
    }
    return { token: accessToken, clientId: r.clientId, scopes: r.scopes, expiresAt: Math.floor(r.expiresAt.getTime() / 1000), resource: r.resource ? new URL(r.resource) : undefined, extra: { userId: r.userId, familyId: r.familyId } };
  }

  /** RFC 7009: revoking either token of a sign-in ends the whole family. Unknown tokens answer 200. */
  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const [r] = await this.db.select().from(oauthTokens).where(eq(oauthTokens.tokenHash, sha256(request.token))).limit(1);
    if (!r || r.clientId !== client.client_id) return;
    await this.db.update(oauthTokens).set({ revokedAt: new Date() }).where(and(eq(oauthTokens.familyId, r.familyId), isNull(oauthTokens.revokedAt)));
  }

  /** `generation` is the sign-in generation the grant was made in (a code's, a refresh token's); default the account's current one. */
  async issue(clientId: string, userId: string, scopes: string[], resource: string | null, familyId: string, db: Db = this.db, generation?: number): Promise<IssuedTokens> {
    const access = token("sat_"), refresh = token("srt_");
    if (generation === undefined) generation = await signInGeneration(db, userId);
    const now = Date.now();
    await db.insert(oauthTokens).values([
      { tokenHash: sha256(access), kind: "access", clientId, userId, familyId, scopes, resource, generation, expiresAt: new Date(now + ACCESS_TTL) },
      { tokenHash: sha256(refresh), kind: "refresh", clientId, userId, familyId, scopes, resource, generation, expiresAt: new Date(now + REFRESH_TTL) },
    ]);
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: scopes.join(" ") };
  }

  private async touchClient(clientId: string): Promise<void> {
    await this.db.update(oauthClients).set({ lastUsedAt: new Date() }).where(eq(oauthClients.clientId, clientId));
  }
}

export class TokenProblem extends Error {
  constructor(public readonly code: "unauthorized" | "token_expired", message: string) { super(message); }
}

// ---------- pending requests and codes ----------

type PendingRow = typeof oauthPending.$inferSelect;

/** The consent page's request, for the buttons on it: the id must match the pending cookie and the session that saw the page (audit 2 H1). */
export async function loadPending(deps: Deps, c: Context, id?: string | null): Promise<PendingRow | null> {
  const fromCookie = getCookie(c, PENDING_COOKIE);
  // audit 3 Medium 5: the form must name its request, and it must be the one this browser's cookie holds
  if (!fromCookie || !id || id !== fromCookie) return null;
  const [r] = await deps.db.select().from(oauthPending).where(eq(oauthPending.id, fromCookie)).limit(1);
  if (!r || r.expiresAt.getTime() <= Date.now()) return null;
  const sid = (c as Context<AppEnv>).get("sid");
  if (!sid || r.viewerSid !== sidKey(sid)) return null;
  return r;
}

/**
 * Audit 2 H1. Sign in with One pressed on a consent page: the request is marked approved by this session.
 * Only an approved request can start a One sign-in for an OAuth client, and only once.
 */
export async function approvePending(deps: Deps, c: Context, p: PendingRow): Promise<void> {
  await deps.db.update(oauthPending).set({ approvedSid: sidKey((c as Context<AppEnv>).get("sid")), oneState: null }).where(eq(oauthPending.id, p.id));
}

/** /api/one/authorize?oauth=1&p=<id>: the request this session approved, not yet tied to a One sign-in. */
export async function approvedPending(deps: Deps, c: Context, id: string | undefined): Promise<PendingRow | null> {
  const sid = (c as Context<AppEnv>).get("sid");
  if (!id || !sid) return null;
  const [r] = await deps.db.select().from(oauthPending)
    .where(and(eq(oauthPending.id, id), eq(oauthPending.approvedSid, sidKey(sid)), isNull(oauthPending.oneState), sql`${oauthPending.expiresAt} > now()`)).limit(1);
  return r ?? null;
}

/** Ties the approved request to One's OAuth state for the sign-in that starts now (a hash; the state itself stays in the URL). */
export async function bindOneState(deps: Deps, id: string, state: string): Promise<boolean> {
  const r = await deps.db.update(oauthPending).set({ oneState: sha256(`one-state:${state}`) })
    .where(and(eq(oauthPending.id, id), isNull(oauthPending.oneState))).returning({ id: oauthPending.id });
  return r.length === 1;
}

/**
 * The One callback: takes, once, the request this session approved for exactly this One sign-in (its state).
 * A consent page opened later, a request nobody approved, or another browser's request never matches.
 */
export async function claimApprovedPending(deps: Deps, c: Context, state: string | null | undefined): Promise<PendingRow | null> {
  const sid = (c as Context<AppEnv>).get("sid");
  if (!state || !sid) return null;
  const rows = await deps.db.delete(oauthPending)
    .where(and(eq(oauthPending.oneState, sha256(`one-state:${state}`)), eq(oauthPending.approvedSid, sidKey(sid)), sql`${oauthPending.expiresAt} > now()`))
    .returning();
  return rows[0] ?? null;
}

export async function dropPending(deps: Deps, c: Context, id: string): Promise<void> {
  await deps.db.delete(oauthPending).where(eq(oauthPending.id, id));
  deleteCookie(c, PENDING_COOKIE, { path: "/" });
}

function clientRedirect(p: PendingRow, params: Record<string, string>): string {
  const u = new URL(p.redirectUri);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  if (p.state) u.searchParams.set("state", p.state);
  return u.toString();
}

/**
 * Mints the one-time code for this pending request and answers the redirect to the client (audit 3 High 2).
 * `snap` is what the authorization saw (account, its generation, the browser session); the code is made only if all
 * of it still holds, in the same transaction that inserts it, and carries exactly that generation. `consume`: the
 * consent page's own approval takes the pending row in that transaction too (it must still be this session's), so
 * two approvals cannot both get a code. The One callback already took its row (claimApprovedPending).
 */
export async function finishPending(deps: Deps, c: Context, p: PendingRow, snap: SignInSnapshot, opts: { consume: boolean }): Promise<Response> {
  const code = token("sac_");
  const issued = await inTxRetry(deps.db, async (tx) => {
    // the account row first (lockAccount inside assertSignInHolds), then the pending row
    try { await assertSignInHolds(tx, snap, (m) => markerLive(m, deps.env), sidKey); } catch (e) { if (e instanceof SignInChanged) return false; throw e; }
    if (opts.consume) {
      const taken = await tx.delete(oauthPending)
        .where(and(eq(oauthPending.id, p.id), snap.sid ? eq(oauthPending.viewerSid, sidKey(snap.sid)) : sql`false`, sql`${oauthPending.expiresAt} > now()`))
        .returning({ id: oauthPending.id });
      if (!taken.length) return false;
    }
    await tx.insert(oauthCodes).values({
      codeHash: sha256(code), clientId: p.clientId, userId: snap.userId, redirectUri: p.redirectUri, codeChallenge: p.codeChallenge,
      scopes: p.scopes, resource: p.resource, generation: snap.generation, expiresAt: new Date(Date.now() + CODE_TTL),
    });
    return true;
  });
  deleteCookie(c, PENDING_COOKIE, { path: "/" });
  if (!issued) {
    await deps.db.delete(oauthPending).where(eq(oauthPending.id, p.id));
    return c.redirect(clientRedirect(p, { error: "access_denied", error_description: "The sign-in ended before access was given. Start again from your app." }), 302);
  }
  // RFC 9207 iss: the origin the client discovered us on (its resource), else SEARCHABLE_PUBLIC_URL.
  const iss = p.resource && resourceKind(deps, p.resource) ? new URL(p.resource).origin : new URL(deps.env.PUBLIC_URL).origin;
  return c.redirect(clientRedirect(p, { code, iss }), 302);
}

/** What the browser's signed-in account looks like right now, for an authorization it is about to give (audit 3 High 2). */
export function snapshotOf(user: { id: string; signinGeneration: number; isSample: boolean }, sid: string | null): SignInSnapshot {
  return { userId: user.id, generation: user.signinGeneration, sid: sid || null, isSample: user.isSample };
}

export async function denyPending(deps: Deps, c: Context, p: PendingRow, error = "access_denied", description = "The user declined."): Promise<Response> {
  await dropPending(deps, c, p.id);
  return c.redirect(clientRedirect(p, { error, error_description: description }), 302);
}

/** Names an app could borrow to look like something the person trusts (E-05, E-52). */
const KNOWN_APPS = /\b(claude|anthropic|codex|openai|chatgpt|cursor|copilot|github|gemini|google|windsurf|vs ?code|visual studio|zed|one|withone|search for)\b/i;
export const claimsKnownApp = (name: string) => KNOWN_APPS.test(name);

async function renderConsent(deps: Deps, c: Context<AppEnv>, pendingId: string): Promise<string> {
  const [p] = await deps.db.select().from(oauthPending).where(eq(oauthPending.id, pendingId));
  const [cl] = await deps.db.select().from(oauthClients).where(eq(oauthClients.clientId, p!.clientId));
  const user = await signedInUser(c);
  const redirect = new URL(p!.redirectUri);
  const redirectKind = redirect.protocol === "http:" || (redirect.protocol === "https:" && ["localhost", "127.0.0.1", "[::1]"].includes(redirect.hostname)) ? "loopback" : redirect.protocol === "https:" ? "website" : "app";
  const selfNamed = !!cl && !cl.clientId.startsWith("agc_");
  return consentPage({
    pendingId, clientName: cl?.clientName ?? "An app", redirectHost: redirectKind === "app" ? `${redirect.protocol}//` : redirect.host, redirectKind,
    unverified: selfNamed && claimsKnownApp(cl!.clientName), scopes: p!.scopes,
    user: user ? { name: user.name ?? user.email ?? "your account", isSample: user.isSample } : null,
    oneConfigured: !!deps.oneConnect,
  });
}

// ---------- client authentication (hash compare) ----------

const authenticateClient = (provider: PgOAuthProvider): MiddlewareHandler => async (c, next) => {
  try {
    const body = (c.req.header("content-type") ?? "").includes("application/json") ? await c.req.json() : await c.req.parseBody();
    let id = typeof body.client_id === "string" ? body.client_id : undefined;
    let secret = typeof body.client_secret === "string" ? body.client_secret : undefined;
    const basic = c.req.header("authorization");
    if (basic?.startsWith("Basic ")) {
      const [u, s] = Buffer.from(basic.slice(6), "base64").toString().split(":");
      id ??= decodeURIComponent(u ?? "");
      secret ??= decodeURIComponent(s ?? "");
    }
    if (!id) throw new InvalidRequestError("client_id is required.");
    const [r] = await provider.db.select().from(oauthClients).where(eq(oauthClients.clientId, id)).limit(1);
    if (!r) throw new InvalidClientError("Invalid client_id");
    if (r.clientSecretHash) {
      if (!secret) throw new InvalidClientError("Client secret is required");
      if (!sameHash(r.clientSecretHash, sha256(secret))) throw new InvalidClientError("Invalid client_secret");
    }
    c.set("client" as never, clientInfo(r) as never);
    await next();
  } catch (e) {
    if (e instanceof OAuthError) return c.json(e.toResponseObject(), e instanceof ServerError ? 500 : e instanceof InvalidClientError ? 401 : 400);
    return c.json(new ServerError("Internal Server Error").toResponseObject(), 500);
  }
};

// ---------- routes ----------

function asMetadata(deps: Deps, base: string) {
  return {
    issuer: base,
    authorization_endpoint: `${base}/authorize`,
    token_endpoint: `${base}/token`,
    registration_endpoint: `${base}/register`,
    revocation_endpoint: `${base}/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [...SCOPES],
    authorization_response_iss_parameter_supported: true,
    service_documentation: "https://github.com/withoneai/forkable",
  };
}

function resourceMetadata(base: string, path: "/mcp" | "/api/v1") {
  return {
    resource: `${base}${path}`,
    authorization_servers: [base],
    // The MCP tools only read and ask, so that is all /mcp advertises (clients request what is listed here).
    scopes_supported: path === "/mcp" ? [...MCP_DEFAULT_SCOPES] : [...SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: path === "/mcp" ? "Searchable MCP" : "Searchable REST API",
  };
}

export function mountOAuth(app: Hono<AppEnv>, deps: Deps): PgOAuthProvider {
  const provider = new PgOAuthProvider(deps);
  const noStore: MiddlewareHandler = async (c, next) => { await next(); c.header("Cache-Control", "no-store"); };
  const cors: MiddlewareHandler = async (c, next) => {
    if (c.req.method === "OPTIONS") {
      return c.body(null, 204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type, mcp-protocol-version" });
    }
    await next();
    c.header("Access-Control-Allow-Origin", "*");
  };

  // The issuer follows the request's origin when it is ours, so a client that came in on 127.0.0.1 is not sent to localhost.
  for (const p of ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"]) {
    app.use(p, cors);
    app.get(p, (c) => c.json(asMetadata(deps, baseFor(deps, c))));
  }
  app.use("/.well-known/oauth-protected-resource/*", cors);
  app.use("/.well-known/oauth-protected-resource", cors);
  app.get("/.well-known/oauth-protected-resource", (c) => c.json(resourceMetadata(baseFor(deps, c), "/mcp")));
  app.get("/.well-known/oauth-protected-resource/mcp", (c) => c.json(resourceMetadata(baseFor(deps, c), "/mcp")));
  app.get("/.well-known/oauth-protected-resource/api/v1", (c) => c.json(resourceMetadata(baseFor(deps, c), "/api/v1")));

  // E-05: no CORS on /register, /token and /revoke. Agents, the CLI and scripts are not
  // browsers; a web page must not be able to register an app and read the answer.
  const registerLimit: MiddlewareHandler = async (c, next) => {
    const wait = takeCall("register", REGISTER_LIMIT);
    if (wait) { c.header("Retry-After", String(wait)); return c.json({ error: "temporarily_unavailable", error_description: `Too many apps registered in the last minute. Wait ${wait} s, then try again.` }, 429); }
    return next();
  };
  app.post("/register", noStore, registerLimit, clientRegistrationHandler({ clientsStore: provider.clientsStore, clientSecretExpirySeconds: 0 }) as never);
  app.post("/token", noStore, authenticateClient(provider), tokenHandler(provider) as never);
  app.post("/revoke", noStore, authenticateClient(provider), async (c) => {
    const body = (c.req.header("content-type") ?? "").includes("application/json") ? await c.req.json() : await c.req.parseBody();
    if (typeof body.token !== "string" || !body.token) return c.json(new InvalidRequestError("token is required.").toResponseObject(), 400);
    await provider.revokeToken((c as unknown as Context<{ Variables: { client: OAuthClientInformationFull } }>).get("client"), { token: body.token, token_type_hint: typeof body.token_type_hint === "string" ? body.token_type_hint : undefined });
    return c.json({});
  });

  app.get("/authorize", authorizeHandler(provider) as never);

  /** The consent page's buttons. The pending id must match the httpOnly, SameSite=Lax pending cookie. */
  app.post("/oauth/consent", async (c) => {
    const form = await c.req.parseBody();
    const origin = c.req.header("origin");
    // audit 3 Medium 5: an Origin is required and must be this Searchable's (a missing or "null" Origin is refused)
    if (!origin || origin === "null" || (!origins(deps).includes(origin) && origin !== baseFor(deps, c))) {
      return c.html(messagePage("That did not come from this page", "Start the sign-in again from your app."), 403);
    }
    const p = await loadPending(deps, c, typeof form.pending === "string" ? form.pending : null);
    if (!p) return c.html(messagePage("This sign-in expired", "Sign-in requests last ten minutes. Start again from your app."), 400);
    const action = String(form.action ?? "");
    if (action === "deny") return denyPending(deps, c, p);
    if (action === "allow") {
      const u = await signedInUser(c);
      if (!u && deps.env.POD) return c.html(messagePage("Open your Searchable first", "Open this Searchable in your browser and enter its password. Then start the sign-in again from your app."), 401);
      if (!u) return c.html(await renderConsent(deps, c, p.id));
      // the account, its generation and this session as the person saw them when pressing Allow
      return finishPending(deps, c, p, snapshotOf(u, c.get("sid")), { consume: true });
    }
    if (action === "sample") {
      if (deps.env.POD) return c.html(messagePage("Not on this Searchable", "This Searchable belongs to one person. Choose Allow."), 400);
      await bootstrapSample(deps);
      await bindSid(deps.db, c.get("sid"), SAMPLE_USER);
      const [sample] = await deps.db.select().from(users).where(eq(users.id, SAMPLE_USER)).limit(1);
      return finishPending(deps, c, p, snapshotOf(sample!, c.get("sid")), { consume: true });
    }
    if (action === "one") {
      if (!deps.oneConnect) return c.html(messagePage("Sign in with One is not set up", "Open /setup/connect on this computer first, or use the Acme sample."), 409);
      await approvePending(deps, c, p);
      return c.redirect(`/api/one/authorize?oauth=1&p=${encodeURIComponent(p.id)}`, 302);
    }
    return c.html(messagePage("Unknown choice", "Start the sign-in again from your app."), 400);
  });

  return provider;
}

// ---------- bearer auth for /api/v1 and /mcp ----------

export interface Bearer { userId: string; user: UserRow; clientId: string; scopes: string[]; auth: AuthInfo }

/** Resolves a bearer token for the given resource. Throws TokenProblem. */
export async function resolveBearer(deps: Deps, provider: PgOAuthProvider, header: string | undefined, path: "mcp" | "api"): Promise<Bearer> {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  if (!m) throw new TokenProblem("unauthorized", "Send Authorization: Bearer <token>. Sign in with `pnpm run searchable login` in the Searchable folder.");
  const auth = await provider.verifyAccessToken(m[1]!);
  const kind = resourceKind(deps, auth.resource?.href);
  if (kind !== "root" && kind !== path) throw new TokenProblem("unauthorized", `This token is for ${auth.resource?.href}, not this resource.`);
  const userId = String(auth.extra?.userId ?? "");
  const [user] = await deps.db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new TokenProblem("unauthorized", "The account behind this token is gone.");
  // A real account answers only while its Sign in with One stands, on the app this server runs now:
  // the same check the browser gets (session.ts signedInUser), so MCP, the CLI and the API end with it (audit 6.2 #7).
  if (!user.isSample) {
    const [grant] = await deps.db.select({ reference: connectUsers.reference, clientId: connectUsers.clientId }).from(connectUsers).where(eq(connectUsers.userId, userId)).limit(1);
    // audit 3 High 5: the right kind of sign-in AND made by the app this server runs now
    if (!markerLive(grant, deps.env) || (await retirementWaiting(deps.db, userId))) {
      throw new TokenProblem("unauthorized", "This account's Sign in with One has ended. Sign in again: open Searchable in the browser, or run `pnpm run searchable login`.");
    }
  }
  return { userId, user, clientId: auth.clientId, scopes: auth.scopes, auth };
}

export function wwwAuthenticate(deps: Deps, c: Context, path: "/mcp" | "/api/v1", problem?: TokenProblem): string {
  const base = baseFor(deps, c);
  const err = problem ? `, error="invalid_token", error_description="${problem.message.replace(/"/g, "'")}"` : "";
  return `Bearer realm="searchable", resource_metadata="${base}/.well-known/oauth-protected-resource${path}"${err}`;
}

/** /api/v1/*: a bearer request becomes that user with that token's scopes; a cookie request passes through untouched. */
export function apiBearer(deps: Deps, provider: PgOAuthProvider): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header("authorization");
    if (!header || !/^Bearer\s/i.test(header)) return next();
    if (isInternalBearer(deps.env, header)) {
      const owner = await podOwner(deps);
      if (!owner) return c.json({ error: { code: "unauthorized", message: "This pod has no owner yet." } }, 401);
      c.set("user", owner);
      // reading progress only: Ask would spend the owner's AI budget
      c.set("scopes", ["search:read", "account:read"]);
      c.set("clientId", "one");
      return next();
    }
    try {
      const b = await resolveBearer(deps, provider, header, "api");
      c.set("user", b.user);
      c.set("scopes", b.scopes);
      c.set("clientId", b.clientId);
    } catch (e) {
      if (!(e instanceof TokenProblem)) throw e;
      c.header("WWW-Authenticate", wwwAuthenticate(deps, c, "/api/v1", e));
      return c.json({ error: { code: e.code, message: e.message } }, 401);
    }
    // a bearer's calls a minute (robustness): 429 with Retry-After and what to do
    const wait = takeCall(`api:${c.get("clientId")}`, API_LIMIT);
    if (wait) {
      c.header("Retry-After", String(wait));
      return c.json({ error: { code: "rate_limited", message: tooMany(wait, API_LIMIT) } }, 429);
    }
    return next();
  };
}

// ---------- agent sign-ins (SPEC 16.5) ----------

/**
 * A sign-in for one of the person's coding agents, issued when they click Connect
 * on the Agents screen: the click in their own signed-in session, on this computer,
 * with an exact same-origin check, is the consent. It is a normal OAuth client
 * ("Searchable for Claude Code") with a rotating token pair bound to /mcp and the read
 * and ask scopes only, listed under Signed-in apps and revocable like any other.
 * The tokens go to SEARCHABLE_HOME/agents/<agent>-token.json (0600) for the stdio
 * bridge, never into the agent's own config.
 */
export async function issueAgentSignIn(deps: Deps, userId: string, o: { agentId: string; clientName: string; resource: string; holds?: SignInSnapshot }): Promise<{ clientId: string; tokens: IssuedTokens }> {
  const provider = new PgOAuthProvider(deps);
  const software = `withone-search-agent:${o.agentId}`;
  const rows = await deps.db.select().from(oauthClients).where(eq(oauthClients.clientName, o.clientName));
  // agc_ ids are minted here only, so a self-registered app can never pose as an agent's client (E-52)
  let clientId = rows.find((r) => r.clientId.startsWith("agc_") && (r.metadata as Record<string, unknown>)?.software_id === software)?.clientId;
  if (!clientId) {
    clientId = localId("agc");
    await insertClient(deps.db, {
      client_id: clientId, client_name: o.clientName, redirect_uris: ["http://127.0.0.1/callback"], token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: "search:read search:ask",
    } as unknown as OAuthClientInformationFull, { dcr: false, metadata: { software_id: software } });
  }
  // audit 3 High 2: in one transaction, only while the sign-in the click came from still holds (its generation, the
  // browser session, the live marker), and stamped with exactly that generation. One live sign-in per agent: a new
  // Connect replaces the old one.
  const cid = clientId;
  const tokens = await inTxRetry(deps.db, async (tx) => {
    let generation: number;
    if (o.holds) {
      if (o.holds.userId !== userId) throw new SignInChanged("The sign-in changed before access was given.");
      await assertSignInHolds(tx, o.holds, (m) => markerLive(m, deps.env), sidKey);
      generation = o.holds.generation;
    } else {
      generation = (await lockAccount(tx, userId)) ?? -1;
    }
    await tx.update(oauthTokens).set({ revokedAt: new Date() }).where(and(eq(oauthTokens.userId, userId), eq(oauthTokens.clientId, cid), isNull(oauthTokens.revokedAt)));
    return provider.issue(cid, userId, ["search:read", "search:ask"], o.resource, localId("fam"), tx, generation);
  });
  return { clientId, tokens };
}

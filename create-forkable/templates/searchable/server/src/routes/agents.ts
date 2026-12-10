// The Agents screen's routes (CONTRACT 6.4): browser session only, this computer
// only (Host and Origin on loopback), and never on a hosted build. They read and
// write the coding agents' own config files, so nothing else may reach them.

import { Hono, type Context } from "hono";
import { sql } from "drizzle-orm";
import type { Db } from "@searchable/core";
import type { AgentId, AgentPrompt, AgentsResponse } from "@searchable/core";
import { isHosted } from "@searchable/core/local-agent";
import { ConfigError } from "../agent-config.js";
import { setupSentence } from "../agent-docs.js";
import { AGENT_IDS, agentRows, bridgeClientName, checkAgent, connectAgent, disconnectAgent, type AgentContext } from "../agents.js";
import { issueAgentSignIn, origins, snapshotOf } from "../oauth.js";
import { SignInChanged } from "../signin-generation.js";
import { forgetAgentClients } from "../agent-signins.js";
import { bootstrapSample, SAMPLE_USER } from "../sample.js";
import type { AppEnv } from "../deps.js";
import { ApiError, notSignedIn } from "../errors.js";
import { requireUser } from "../session.js";
import { oauthClientRows, revokeClients } from "./account.js";
import { cookieOnly } from "./lib.js";
import { localOnly } from "./setup.js";

export const agentRoutes = new Hono<AppEnv>();

export const OWN_ACCOUNT_NOTE = "Connected to your own account, not the sample. It keeps searching your own things while this window shows the sample.";
export const SAMPLE_AGENTS_NOTE = "You are looking at the Acme sample. Apps you connected with your own account keep searching your own account. Press Connect here only if you want an app to search the sample instead.";

/** The real (not sample) account with the most recent live agent sign-in, if any. */
async function realAgentOwner(db: Db): Promise<string | null> {
  const rows = (await db.execute(sql`
    select t.user_id from oauth_tokens t join users u on u.id = t.user_id
    where not u.is_sample and t.kind = 'refresh' and t.revoked_at is null and t.expires_at > now()
    order by coalesce(t.last_used_at, t.created_at) desc limit 1`)).rows as { user_id: string }[];
  return rows[0]?.user_id ?? null;
}

function guard(c: Context<AppEnv>): void {
  cookieOnly(c);
  if (isHosted()) throw new ApiError(404, "not_found", "Agents connect only to a Searchable running on your own computer.");
  localOnly(c, AGENTS_LOCAL_ONLY);
}

/** Said when the Agents routes are reached from anywhere but this computer's own Searchable page. */
export const AGENTS_LOCAL_ONLY = "Apps can be connected only from Searchable on this computer. Open Searchable here, go to Agents, and try again.";

/** The pages allowed to change an agent's config: this server and its own dev UI, nothing else on localhost. */
export function allowedOrigins(c: Context<AppEnv>): string[] {
  const env = c.get("deps").env;
  const list = [...origins(c.get("deps"))];
  if (env.UI_URL) {
    const u = new URL(env.UI_URL);
    list.push(u.origin, `${u.protocol}//localhost:${u.port}`, `${u.protocol}//127.0.0.1:${u.port}`);
  }
  return [...new Set(list)];
}

/**
 * Every port on localhost is one "site" to the browser, so the SameSite session
 * cookie alone would let any local page click Connect. A write needs the exact
 * Origin of this server or its UI, and a browser that says it is not cross-site.
 */
export function sameOriginWrite(c: Context<AppEnv>, what = "your agents"): void {
  const origin = c.req.header("origin");
  if (!origin) throw new ApiError(403, "forbidden_origin", "This change needs to come from Searchable's own page.");
  if (!allowedOrigins(c).includes(origin)) throw new ApiError(403, "forbidden_origin", `${origin} may not change ${what}. Open Searchable itself.`);
  const site = c.req.header("sec-fetch-site");
  if (site && site !== "same-origin") throw new ApiError(403, "forbidden_origin", "This change needs to come from Searchable's own page.");
}

export function agentContext(c: Context<AppEnv>): AgentContext {
  const deps = c.get("deps");
  return { searchHome: deps.env.HOME, base: baseOf(c), root: deps.env.ROOT };
}

/** The address agents should use: the one this page came in on when it is loopback, else the server's own. */
function baseOf(c: Context<AppEnv>): string {
  const env = c.get("deps").env;
  const host = (c.req.header("host") ?? "").replace(/:\d+$/, "");
  return host === "127.0.0.1" ? `http://127.0.0.1:${env.PORT}` : `http://localhost:${env.PORT}`;
}

function idOf(c: Context<AppEnv>): AgentId {
  const id = c.req.param("id") as AgentId;
  if (!AGENT_IDS.includes(id)) throw new ApiError(404, "not_found", "No such agent.");
  return id;
}

function toApiError(e: unknown): unknown {
  if (e instanceof ConfigError) return new ApiError(e.code === "not_found" ? 404 : e.code === "failed" ? 500 : 409, e.code === "failed" ? "agent_failed" : e.code, e.message);
  return e;
}

agentRoutes.get("/agents", async (c) => {
  guard(c);
  const deps = c.get("deps");
  const u = await requireUser(c);
  const ctx = agentContext(c);
  const clients = await oauthClientRows(deps.db, u.id);
  const mcpUrl = `${ctx.base}/mcp`;
  let agents = agentRows(ctx, clients);
  let sampleNote: string | null = null;
  if (u.isSample) {
    // The browser shows the sample, but agents connected under the real account keep
    // reading the real account (their token names it). Show them as they are.
    const owner = await realAgentOwner(deps.db);
    if (owner) {
      const real = agentRows(ctx, await oauthClientRows(deps.db, owner));
      const kept = real.filter((r) => r.state === "connected").map((r) => r.id);
      agents = agents.map((row) => (kept.includes(row.id) && row.state !== "connected" ? { ...real.find((r) => r.id === row.id)!, note: OWN_ACCOUNT_NOTE } : row));
      if (kept.length) sampleNote = SAMPLE_AGENTS_NOTE;
    }
  }
  const body: AgentsResponse = {
    local: true, mcpUrl, startUrl: `${ctx.base}/start.md`, setupSentence: setupSentence(ctx.base),
    genericJson: JSON.stringify({ mcpServers: { search: { type: "http", url: mcpUrl } } }, null, 2),
    agents, sampleNote,
  };
  return c.json(body);
});

agentRoutes.post("/agents/:id/connect", async (c) => {
  guard(c);
  sameOriginWrite(c);
  const u = await requireUser(c);
  const deps = c.get("deps");
  const ctx = agentContext(c);
  ctx.loadClients = () => oauthClientRows(deps.db, u.id);
  ctx.clients = await ctx.loadClients();
  // One click: the agent's own sign-in, bound to /mcp, issued from this session.
  ctx.issueSignIn = async (id) => {
    // audit 3 High 2: issued only while this session's sign-in, as it was at the click, still holds
    const { clientId, tokens } = await issueAgentSignIn(deps, u.id, { agentId: id, clientName: bridgeClientName(id), resource: `${ctx.base}/mcp`, holds: snapshotOf(u, c.get("sid")) })
      .catch((e: unknown) => { if (e instanceof SignInChanged) throw notSignedIn(); throw e; });
    return { clientId, accessToken: tokens.access_token, refreshToken: tokens.refresh_token, expiresAt: new Date(Date.now() + Number(tokens.expires_in ?? 3600) * 1000).toISOString(), scopes: (tokens.scope ?? "").split(" ").filter(Boolean) };
  };
  try {
    const r = await connectAgent(idOf(c), ctx);
    return c.json({ ...r, agent: agentRows(ctx, await ctx.loadClients()).find((a) => a.id === r.agent.id)! });
  } catch (e) { throw toApiError(e); }
});

agentRoutes.delete("/agents/:id", async (c) => {
  guard(c);
  sameOriginWrite(c);
  const u = await requireUser(c);
  const deps = c.get("deps");
  const ctx = agentContext(c);
  const id = idOf(c);
  try {
    // sign the agent out too: its tokens stop working now, not in 30 days
    const before = agentRows(ctx, await oauthClientRows(deps.db, u.id)).find((a) => a.id === id)!;
    const r = await disconnectAgent(id, ctx);
    await revokeClients(deps.db, u.id, before.clientIds);
    await forgetAgentClients(deps.db, u.id, before.clientIds);
    return c.json({ ...r, agent: agentRows(ctx, await oauthClientRows(deps.db, u.id)).find((a) => a.id === id)! });
  } catch (e) { throw toApiError(e); }
});

/** Asks the agent again whether it sees Searchable (its own `mcp get`, or its settings file). */
agentRoutes.post("/agents/:id/check", async (c) => {
  guard(c);
  sameOriginWrite(c);
  const u = await requireUser(c);
  const deps = c.get("deps");
  const ctx = agentContext(c);
  ctx.clients = await oauthClientRows(deps.db, u.id);
  try {
    const id = idOf(c);
    const check = await checkAgent(id, ctx);
    return c.json({ check, agent: agentRows(ctx, ctx.clients).find((a) => a.id === id)! });
  } catch (e) { throw toApiError(e); }
});

/**
 * The hook onboarding and the app shell call (A-01): should Searchable lead this person
 * to connect an AI app, and which one. Cheap: reads config files, never runs an agent.
 * Hosted or not on this computer: never shows.
 */
export async function agentPrompt(c: Context<AppEnv>): Promise<AgentPrompt> {
  const deps = c.get("deps");
  const u = await requireUser(c);
  const rows = agentRows(agentContext(c), await oauthClientRows(deps.db, u.isSample ? (await realAgentOwner(deps.db)) ?? u.id : u.id));
  const connected = rows.filter((r) => r.state === "connected").map((r) => r.id);
  const waiting = rows.find((r) => r.state === "added");
  const installed = rows.filter((r) => r.found && r.state !== "connected").map((r) => r.id);
  const order: AgentId[] = ["claude-desktop", "claude-code", "cursor", "codex"];
  const suggest = order.find((id) => installed.includes(id)) ?? null;
  if (connected.length) return { show: false, connected, suggest: null, reason: "connected", text: null };
  if (waiting) return { show: true, connected, suggest: waiting.id, reason: "one_step_left", text: `${waiting.name} has one step left before it can use Searchable.` };
  if (!suggest) return { show: false, connected, suggest: null, reason: "no_app", text: null };
  const name = rows.find((r) => r.id === suggest)!.name;
  return { show: true, connected, suggest, reason: "not_connected", text: `Ask ${name === "Claude Desktop" ? "Claude" : name} about your mail, meetings and deals. Connect it in one click.` };
}

agentRoutes.get("/agents/prompt", async (c) => {
  if (isHosted()) return c.json({ show: false, connected: [], suggest: null, reason: "hosted", text: null } satisfies AgentPrompt);
  cookieOnly(c);
  // S2-5: it reads the agents' config files, so it answers only on this computer's own address
  localOnly(c, AGENTS_LOCAL_ONLY);
  return c.json(await agentPrompt(c));
});

/**
 * A-03: `searchable install <agent> --sample` signs an agent in to the Acme sample with
 * no browser, so an agent can set itself up end to end and try Searchable before any
 * tool is connected. Only the sample (made-up data), only from a program on this
 * computer: loopback Host, and no Origin header (every browser sends one on a POST,
 * so no web page can reach this). A real account still needs the person's own
 * Connect click or browser sign-in.
 */
agentRoutes.post("/agents/:id/sample-sign-in", async (c) => {
  if (isHosted()) throw new ApiError(404, "not_found", "Not on a hosted Searchable.");
  cookieOnly(c);
  localOnly(c, AGENTS_LOCAL_ONLY);
  if (c.req.header("origin") || c.req.header("sec-fetch-site")) throw new ApiError(403, "forbidden_origin", "The sample sign-in is for programs on this computer, not web pages.");
  const deps = c.get("deps");
  const id = idOf(c);
  await bootstrapSample(deps);
  const base = agentContext(c).base;
  const { clientId, tokens } = await issueAgentSignIn(deps, SAMPLE_USER, { agentId: id, clientName: bridgeClientName(id), resource: `${base}/mcp` });
  return c.json({ clientId, accessToken: tokens.access_token, refreshToken: tokens.refresh_token, expiresAt: new Date(Date.now() + Number(tokens.expires_in ?? 3600) * 1000).toISOString(), scopes: (tokens.scope ?? "").split(" ").filter(Boolean), sample: true });
});

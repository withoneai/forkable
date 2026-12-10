// The whole API on Hono. Static files and the dev redirect are node.ts's job.

import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv, Deps } from "./deps.js";
import { errorToResponse } from "./errors.js";
import { sessionMiddleware } from "./session.js";
import { mountConnectRoutes } from "./connect.js";
import { connectModeOf } from "./config.js";
import { accountRoutes } from "./routes/account.js";
import { dataRoutes } from "./routes/data.js";
import { deepHealth } from "./doctor.js";
import { localOnly } from "./routes/setup.js";
import { chatRoutes } from "./routes/chat.js";
import { profileRoutes } from "./routes/profiles.js";
import { searchRoutes } from "./routes/search.js";
import { setupRoutes } from "./routes/setup.js";
import { sourceRoutes } from "./routes/sources.js";
import { apiBearer, mountOAuth } from "./oauth.js";
import { mountMcp } from "./mcp.js";
import { agentRoutes } from "./routes/agents.js";
import { mountAgentDocs } from "./agent-routes.js";
import { openApi } from "./openapi.js";
import { requestGuard, securityHeaders } from "./security.js";

export function createApp(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { c.set("deps", deps); await next(); });
  app.use("*", securityHeaders);
  app.use("*", requestGuard);
  app.use("/api/*", sessionMiddleware);
  app.onError((err, c) => errorToResponse(c, err));
  app.notFound((c) => c.json({ error: { code: "not_found", message: "No such route." } }, 404));

  /** Audit 4 item 2: sign-outs after a lost grant that failed and wait for the scheduler's retry (0 when all is well). */
  const waitingRetirements = async (db: typeof deps.db) => {
    const r = await db.execute(sql`select count(*)::int as n from connect_retirements`).catch(() => null);
    return Number((r?.rows[0] as { n?: number } | undefined)?.n ?? 0);
  };
  app.get("/api/health", async (c) => {
    if (c.req.query("deep") !== "1") return c.json({ ok: true, version: deps.version, capability: deps.capability, db: deps.dbInfo.kind, publicUrl: deps.env.PUBLIC_URL, connect: { mode: connectModeOf(deps.env), signIn: !!deps.oneConnect, retirementsWaiting: await waitingRetirements(deps.db) } });
    // what is wrong and what to do (E-29): on this computer only, it names sources and folders
    localOnly(c as never, "The deep health check answers only on this computer.");
    const r = await deepHealth(deps);
    return c.json({ ...r, capability: deps.capability, db: deps.dbInfo.kind }, r.ok ? 200 : 503);
  });
  mountConnectRoutes(app, deps);
  // OAuth authorization server (CLI, scripts, MCP clients) and the MCP endpoint.
  app.use("/oauth/*", sessionMiddleware);
  app.use("/authorize", sessionMiddleware);
  const oauth = mountOAuth(app, deps);
  mountMcp(app, deps, oauth);
  mountAgentDocs(app, deps);

  // A-23: the REST API in OpenAPI, for agents and scripts
  app.get("/api/openapi.json", (c) => c.json(openApi(new URL(c.req.url).origin)));
  app.get("/openapi.json", (c) => c.json(openApi(new URL(c.req.url).origin)));

  const v1 = new Hono<AppEnv>();
  v1.use("*", apiBearer(deps, oauth));
  // A-23: a program that is not signed in is told how, in its own terms, with WWW-Authenticate
  v1.use("*", async (c, next) => {
    await next();
    if (c.res.status !== 401 || c.req.header("cookie")?.includes("search_sid") || c.req.header("sec-fetch-mode")) return;
    const body = await c.res.clone().json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
    const origin = new URL(c.req.url).origin;
    const message = body?.error?.code === "not_signed_in"
      ? `Not signed in. Send Authorization: Bearer <token>. Get one with \`pnpm run searchable login\` in the Searchable folder, or by OAuth (${origin}/.well-known/oauth-protected-resource/api/v1). The API is described at ${origin}/api/openapi.json.`
      : body?.error?.message ?? "Not signed in.";
    c.res = new Response(JSON.stringify({ error: { code: body?.error?.code ?? "unauthorized", message } }), {
      status: 401,
      headers: { "content-type": "application/json", "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/api/v1"` },
    });
  });
  v1.route("/", accountRoutes);
  v1.route("/", searchRoutes);
  v1.route("/", chatRoutes);
  v1.route("/", sourceRoutes);
  v1.route("/", profileRoutes);
  v1.route("/", setupRoutes);
  v1.route("/", agentRoutes);
  v1.route("/", dataRoutes);
  app.route("/api/v1", v1);
  return app;
}

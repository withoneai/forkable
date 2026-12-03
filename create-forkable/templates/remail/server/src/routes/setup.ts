import { Hono, type Context } from "hono";
import { CONNECT_FIELDS, checkConnectField, type ConnectFieldName, type ConnectSetupInput, type ConnectSetupResponse } from "@remail/core/connect-setup";
import { connectConfigured, localRedirectUri, readConnectEnv } from "../config.js";
import type { ConnectName } from "../connect-store.js";
import type { AppEnv } from "../deps.js";
import { HttpError, badRequest } from "../errors.js";
import { readJson } from "./lib.js";

// The Connect setup screen (local mode only). Write-only: no route returns a
// stored value, only that it is saved, where, when, and its last four. Values
// arrive in a JSON body and go straight to the store; they are never logged,
// never put in an event, never in an error message.

export const setupRoutes = new Hono<AppEnv>();

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The setup routes answer only this machine's own pages: no other host, no other origin. */
function guard(c: Context<AppEnv>) {
  const setup = c.get("deps").connectSetup;
  if (!setup) throw new HttpError(404, "not_available", "Connect setup runs in local mode only.");
  const host = (c.req.header("host") ?? "").replace(/:\d+$/, "");
  if (!LOCAL_HOSTS.has(host)) throw new HttpError(403, "forbidden", "Connect setup answers only on this computer.");
  const origin = c.req.header("origin");
  if (origin && c.req.method !== "GET") {
    let ok = false;
    try { ok = LOCAL_HOSTS.has(new URL(origin).hostname); } catch { ok = false; }
    if (!ok) throw new HttpError(403, "forbidden", "Connect setup answers only on this computer.");
  }
  return setup;
}

function status(c: Context<AppEnv>): ConnectSetupResponse {
  const deps = c.get("deps");
  const setup = deps.connectSetup!;
  const stored = setup.store.status();
  const env = deps.env;
  const missing = CONNECT_FIELDS.filter((f) => f.required && !env[f.name]).map((f) => f.name);
  const shadowed = setup.resolution.shadowedClientId;
  return {
    available: true,
    configured: connectConfigured(env),
    source: setup.resolution.source,
    clientId: env.ONE_CLIENT_ID ?? null,
    needsSecrets: !!env.ONE_CLIENT_ID && (!env.ONE_CLIENT_SECRET || !env.ONE_CONNECT_KEY),
    missing,
    shadowed: shadowed ? { hint: shadowed.slice(-4) } : null,
    create: setup.creator.get(),
    redirectUri: env.ONE_REDIRECT_URI ?? localRedirectUri(env.PORT),
    storage: setup.store.preferred,
    fields: CONNECT_FIELDS.map((f) => {
      const e = stored[f.name];
      return { name: f.name, saved: !!e, where: e?.where ?? null, updatedAt: e?.updatedAt ?? null, hint: e?.hint ?? null };
    }),
  };
}

/** Picks up .env changes made outside the server (`pnpm connect` in a terminal) before answering. */
async function freshen(c: Context<AppEnv>): Promise<void> {
  const setup = c.get("deps").connectSetup!;
  if (setup.creator.running) return;
  const snap = JSON.stringify(readConnectEnv(c.get("deps").env.ROOT));
  if (snap !== setup.envSnapshot) await setup.reload();
}

setupRoutes.get("/setup/connect", async (c) => {
  if (!c.get("deps").connectSetup) {
    const body: Partial<ConnectSetupResponse> = { available: false };
    return c.json(body);
  }
  guard(c);
  await freshen(c);
  return c.json(status(c));
});

const SECRETS: ConnectName[] = ["ONE_CLIENT_SECRET", "ONE_CONNECT_KEY"];

/**
 * Save any of the four fields. Empty strings are ignored; use DELETE to clear one.
 *
 * When .env names the app (what `pnpm connect` writes), only its secrets are
 * saved here, stored with that app's client id so the two stay a unit. A
 * different client id is refused: .env would win and the saved one would
 * never run. Whenever the stored client id changes, the old app's other
 * values go, so a new id never pairs with an old secret.
 */
setupRoutes.post("/setup/connect", async (c) => {
  const setup = guard(c);
  const deps = c.get("deps");
  await freshen(c);
  const body = await readJson<ConnectSetupInput>(c);
  const values: Partial<Record<ConnectFieldName, string>> = {};
  const errors: Record<string, string> = {};
  for (const f of CONNECT_FIELDS) {
    const raw = body?.[f.name];
    if (typeof raw !== "string" || !raw.trim()) continue;
    const check = checkConnectField(f.name, raw);
    if (!check.ok) errors[f.name] = check.message;
    else values[f.name] = raw.trim();
  }
  if (Object.keys(errors).length) throw new HttpError(400, "invalid_fields", "Some values are not in the right format.", { fields: errors });
  if (!Object.keys(values).length) throw badRequest("Nothing to save.");

  const fromEnv = readConnectEnv(deps.env.ROOT);
  const toStore: Partial<Record<ConnectName, string>> = { ...values };
  if (fromEnv.ONE_CLIENT_ID) {
    if (values.ONE_CLIENT_ID && values.ONE_CLIENT_ID !== fromEnv.ONE_CLIENT_ID) {
      throw new HttpError(409, "env_app", "Your .env names a different Connect app, and that one wins. To use this app instead, remove ONE_CLIENT_ID from .env first.");
    }
    toStore.ONE_CLIENT_ID = fromEnv.ONE_CLIENT_ID;
    if (fromEnv.ONE_PERMISSION_SET && !values.ONE_PERMISSION_SET) toStore.ONE_PERMISSION_SET = fromEnv.ONE_PERMISSION_SET;
    toStore.ONE_REDIRECT_URI = fromEnv.ONE_REDIRECT_URI ?? localRedirectUri(deps.env.PORT);
  } else {
    // The redirect is the pinned local port's, stored with the app so the client never guesses it.
    toStore.ONE_REDIRECT_URI = localRedirectUri(deps.env.PORT);
  }
  const storedId = (await setup.store.values()).ONE_CLIENT_ID;
  if (toStore.ONE_CLIENT_ID && storedId && storedId !== toStore.ONE_CLIENT_ID) {
    const stale = (["ONE_PERMISSION_SET", ...SECRETS] as ConnectName[]).filter((n) => !(n in toStore));
    if (stale.length) await setup.store.remove(stale);
  }
  await setup.store.set(toStore);
  await setup.reload();
  return c.json(status(c));
});

/**
 * "Create my Connect app": runs `one connect create` on one.connect.ts and
 * answers once the approval link is out (or the run ended). The screen then
 * polls GET /setup/connect, whose `create` says when the human approved.
 */
setupRoutes.post("/setup/connect/create", async (c) => {
  const setup = guard(c);
  await setup.creator.start();
  return c.json(status(c));
});

setupRoutes.delete("/setup/connect/create", (c) => {
  const setup = guard(c);
  setup.creator.cancel();
  return c.json(status(c));
});

setupRoutes.delete("/setup/connect/:name", async (c) => {
  const setup = guard(c);
  const name = c.req.param("name");
  const field = CONNECT_FIELDS.find((f) => f.name === name);
  if (!field) throw badRequest("Not a Connect setting.");
  await setup.store.remove([field.name]);
  await setup.reload();
  return c.json(status(c));
});

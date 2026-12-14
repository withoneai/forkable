// Sign in with One. Two Connect apps can do it (SCOUT_CONNECT, config.ts connectModeOf):
//
// default: Scout's own Connect app (connect-broker/public.json), token mode
//   (default-connect.ts). Nothing to set up. Each person's access and refresh token are sealed
//   on this computer; only the code exchange and the refresh go through Scout's broker, which
//   holds the client secret. Every call goes straight to One on the person's own token.
//
// own: your own Connect app, key mode.
//   1. `pnpm connect` (or "Create my Connect app" on /setup/connect) runs `one connect create`
//      (connect-create.ts). It writes the app's ids to .env after you approve it in the browser.
//   2. You paste the client secret and the Connect key, shown once on that page. They go to the
//      macOS Keychain (connect-store.ts, service scout.connect), never to .env.
//   3. "Continue with One" stores your permanent cu_ id; every call after that is Connect key +
//      cu_ id (one.ts).
// A complete own app wins over the default without a restart (SCOUT_CONNECT unset).

import { createOneConnect, parseUserReference, type OneConnectClient, type OneConnectKeyClient } from "@withone/connect/server";
import { CONNECT_CHOICE, DEFAULT_PORT, HOME, PORT, ROOT, brokerError, connectConfigured, connectEnv, connectModeOf, localRedirectUri, readDefaultApp, resolveConnect, secretsInEnv, type ConnectMode, type ConnectValues } from "./config.js";
import { ConnectStore, type ConnectName } from "./connect-store.js";
import { ConnectCreator } from "./connect-create.js";
import { createDefaultConnect, TOKEN_REFERENCE, type DefaultConnect } from "./default-connect.js";
import { one, q } from "./db.js";
import { setOneConnect } from "./one.js";

/** SCOUT_SECRETS=file keeps the own app's secrets (and the seal key) in 0600 files under SCOUT_HOME instead of the Keychain (tests). */
const SECRETS = process.env.SCOUT_SECRETS === "file" ? "file" : process.env.SCOUT_SECRETS === "keychain" ? "keychain" : undefined;
export const store = new ConnectStore(HOME, SECRETS);
/** The own app's values (ids from .env or the store, secrets from the store only). */
export let resolved: ConnectValues = {};
let mode: ConnectMode = "off";
let client: OneConnectClient | null = null;
let defaultConnect: DefaultConnect | null = null;
let defaultKey = "";
let ownKey = "";
const said = new Set<string>();
const once = (log: (l: string) => void, line: string) => { if (!said.has(line)) { said.add(line); log(line); } };

export const connectMode = () => mode;
/** The token-mode wrapper, when Scout's own app signs people in now. */
export const activeDefault = () => (mode === "default" ? defaultConnect : null);
/** The client id of the Connect app that signs people in now. */
export const activeClientId = () => (mode === "default" ? defaultConnect?.app.clientId ?? null : mode === "own" ? resolved.ONE_CLIENT_ID ?? null : null);

export async function reloadConnect(log: (l: string) => void = () => {}): Promise<OneConnectClient | null> {
  // SCOUT_CONNECT=default or off: the own app's values are never read.
  resolved = CONNECT_CHOICE === "default" || CONNECT_CHOICE === "off" ? {} : resolveConnect(connectEnv(), await store.values());
  mode = connectModeOf(CONNECT_CHOICE, resolved);
  const ignored = secretsInEnv();
  if (ignored.length) once(log, `[scout] ${ignored.join(" and ")} in .env or the shell are ignored. Secrets never go in .env: paste them on /setup/connect.`);

  if (mode === "default") {
    const app = readDefaultApp();
    const bad = app ? brokerError(app.brokerUrl) : "connect-broker/public.json is missing or damaged.";
    if (!app || bad) {
      once(log, `[scout] Sign in with One is off: ${bad}`);
      client = defaultConnect = null;
    } else {
      const key = JSON.stringify(app);
      if (key !== defaultKey || !defaultConnect) {
        defaultConnect = createDefaultConnect(app, HOME, { log });
        defaultKey = key;
      }
      client = defaultConnect.client;
      once(log, `[scout] Sign in with One is on: Scout's own Connect app${app.brokerOverridden ? ` (broker ${app.brokerUrl}, from SCOUT_BROKER_URL, for testing)` : ""}`);
      if (PORT !== DEFAULT_PORT) once(log, `[scout] Scout's own Connect app returns sign-ins to port ${DEFAULT_PORT} only. On port ${PORT}, make your own app (pnpm connect) or sign-in will fail.`);
    }
  } else if (mode === "own" && connectConfigured(resolved)) {
    const key = JSON.stringify(resolved);
    if (key !== ownKey || !client || client.mode !== "key") {
      client = createOwn(resolved);
      ownKey = key;
    }
    once(log, "[scout] Sign in with One is on: your own Connect app");
  } else {
    client = null;
    if (mode === "own") once(log, "[scout] Sign in with One is off until your own Connect app is complete (/setup/connect)");
    if (mode === "off") once(log, "[scout] Sign in with One is off (SCOUT_CONNECT=off)");
  }
  setOneConnect(client);
  return client;
}

function createOwn(v: ConnectValues): OneConnectKeyClient {
  const clientId = v.ONE_CLIENT_ID!;
  return createOneConnect({
    clientId,
    clientSecret: v.ONE_CLIENT_SECRET!,
    redirectUri: v.ONE_REDIRECT_URI!,
    permissionSet: v.ONE_PERMISSION_SET,
    connectKey: v.ONE_CONNECT_KEY!,
    returnTo: "/app",
    userStore: {
      async saveUser(userId, reference) {
        const cu = parseUserReference(reference)?.connectUserId ?? null;
        // a sign-in on the own app leaves no default-app pair behind
        await q("delete from connect_tokens where user_id = $1", [userId]);
        await q(`insert into connect_users (user_id, reference, connect_user_id, client_id, updated_at) values ($1,$2,$3,$4,now())
                 on conflict (user_id) do update set reference = excluded.reference, connect_user_id = excluded.connect_user_id, client_id = excluded.client_id, updated_at = now()`, [userId, reference, cu, clientId]);
      },
      async loadUser(userId) {
        const row = await one<{ reference: string; client_id: string | null }>("select reference, client_id from connect_users where user_id = $1", [userId]);
        if (!row || row.reference === TOKEN_REFERENCE) return null;
        // a sign-in made before Scout kept the app's id counts for the own app; one from another app does not
        return row.client_id === null || row.client_id === clientId ? row.reference : null;
      },
      async clearUser(userId) {
        await q("delete from connect_users where user_id = $1", [userId]);
      },
    },
  }) as OneConnectKeyClient;
}

/**
 * Whether this person's sign-in counts now: made in the mode Scout runs, by the app it runs.
 * A sign-in from another app (or the retired hosted one) needs a fresh sign-in.
 */
export async function signInLive(userId: string): Promise<boolean> {
  const row = await one<{ reference: string; client_id: string | null }>("select reference, client_id from connect_users where user_id = $1", [userId]);
  if (!row || !client) return false;
  const app = activeClientId();
  if (mode === "default") return row.reference === TOKEN_REFERENCE && !!app && row.client_id === app;
  if (mode === "own") return row.reference !== TOKEN_REFERENCE && !row.reference.startsWith("hosted:") && (row.client_id === null || row.client_id === app);
  return false;
}

/** Signs this person out of One here: their tokens (default) or cu_ reference (own) are dropped. Their leads stay. */
export async function forgetSignIn(userId: string): Promise<void> {
  await q("delete from connect_tokens where user_id = $1", [userId]);
  await q("delete from connect_users where user_id = $1", [userId]);
}

/** The own app is complete (the setup screen's "Sign in with One is on" for your own app). */
export const isConfigured = () => connectConfigured(resolved);
export const missing = (): ConnectName[] => (["ONE_CLIENT_ID", "ONE_CLIENT_SECRET", "ONE_CONNECT_KEY"] as ConnectName[]).filter((n) => !resolved[n]);
export const redirectUri = () => resolved.ONE_REDIRECT_URI ?? localRedirectUri();

export const creator = new ConnectCreator({ root: ROOT, onApproved: async () => { await reloadConnect(); } });

/** Who signed in: /users/whoami for the name and email (key mode), /users/me (both modes) for the picture. */
export async function profileOf(c: OneConnectClient, userId: string) {
  const read = async (path: string) => {
    const r = await c.fetch(userId, path);
    return r.ok ? ((await r.json()) as Record<string, any>) : null;
  };
  const [who, me] = await Promise.all([read("/users/whoami").catch(() => null), read("/users/me").catch(() => null)]);
  const u = who?.user ?? {};
  const name = u.name || [me?.firstName, me?.lastName].filter(Boolean).join(" ") || me?.name || null;
  const avatar = typeof me?.avatar === "string" && me.avatar.startsWith("https://") && !/picsum/.test(me.avatar) ? me.avatar : null;
  return { oneUserId: u.id ?? me?.id ?? me?._id ?? null, name, email: (u.email ?? me?.email ?? null)?.toLowerCase() ?? null, avatar };
}

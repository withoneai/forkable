// Pod mode (SEARCHABLE_POD=1): Searchable running as a One cloud agent, one pod per person.
//
// The person approved the Searchable Connect app on One's Connect screen before the pod
// existed; One's dashboard saved the result as a pod secret, mounted read-only at
// /secrets/<secret>/<NAME>. So there is no Sign in with One inside the pod: the pod
// has exactly one owner, already connected, and the pod's gate (port 9119, password
// for people, OAuth pass-through for MCP and the CLI) decides who reaches it.
//
// The gate proves a request passed the password by adding the header x-one-gate with
// the pod's gate token (ONE_GATE_TOKEN), and strips that header from anything a client
// sent. Only such a request makes a browser session the owner. What the gate passes
// through without the password (client registration, the consent page, /token, /mcp)
// carries no proof, so a stranger who reaches the consent page cannot press Allow.
// No gate token set: nobody becomes the owner (closed, not open).
//
// Calls stay the normal key mode (the Connect key plus the owner's connect user id),
// through the same createConnect and one.ts every other Searchable uses.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { parseUserReference } from "@withone/connect/server";
import { dbSchema } from "@searchable/core";
import type { ServerEnv } from "./config.js";
import type { Deps, UserRow } from "./deps.js";

const { users, connectUsers } = dbSchema;

/** The one account a pod serves. Stable, so a restarted pod finds its index again. */
export const POD_OWNER_ID = "usr_pod_owner";

/** The pod's settings: env vars, or files in the pod secret that One's dashboard writes. */
const POD_NAMES = ["ONE_CLIENT_ID", "ONE_CONNECT_KEY", "ONE_CONNECT_USER_REFERENCE", "SEARCHABLE_PUBLIC_URL"] as const;
type PodName = (typeof POD_NAMES)[number];

export interface PodConfig {
  clientId: string;
  connectKey: string;
  /** `cu_…`, plus `;org=` / `;project=` when the grant was made from a shared space. */
  reference: string;
  publicUrl?: string;
}

export const isPod = (): boolean => process.env.SEARCHABLE_POD === "1";

/** A secret file may still carry the name from before the rename. */
const OLD_FILE: Partial<Record<PodName, string>> = { SEARCHABLE_PUBLIC_URL: "SEARCH_PUBLIC_URL" };

/**
 * The pod's four settings. An env var wins; a name with no env var is read from the
 * mounted secret folders (`/secrets/<secret>/<NAME>`, or SEARCHABLE_SECRETS_DIR).
 */
export function readPodSecrets(dir: string = process.env.SEARCHABLE_SECRETS_DIR ?? "/secrets", vars: NodeJS.ProcessEnv = process.env): Partial<Record<PodName, string>> {
  const found: Partial<Record<PodName, string>> = {};
  for (const name of POD_NAMES) {
    const value = vars[name]?.trim();
    if (value) found[name] = value;
  }
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir)) {
    const folder = join(dir, entry);
    try { if (!statSync(folder).isDirectory()) continue; } catch { continue; }
    for (const name of POD_NAMES) {
      if (found[name]) continue;
      for (const fileName of [name, OLD_FILE[name]]) {
        if (!fileName || found[name]) continue;
        const file = join(folder, fileName);
        if (!existsSync(file)) continue;
        const value = readFileSync(file, "utf8").trim();
        if (value) found[name] = value;
      }
    }
  }
  return found;
}

export function readPodConfig(dir?: string): PodConfig {
  const s = readPodSecrets(dir);
  const missing = (["ONE_CLIENT_ID", "ONE_CONNECT_KEY", "ONE_CONNECT_USER_REFERENCE"] as const).filter((n) => !s[n]);
  if (missing.length) throw new Error(`pod mode: ${missing.join(", ")} not set. Set each as an env var, or as a file in the pod's secret folder.`);
  if (!parseUserReference(s.ONE_CONNECT_USER_REFERENCE!)) throw new Error("pod mode: ONE_CONNECT_USER_REFERENCE is not a connect user reference (cu_…).");
  return { clientId: s.ONE_CLIENT_ID!, connectKey: s.ONE_CONNECT_KEY!, reference: s.ONE_CONNECT_USER_REFERENCE!, publicUrl: s.SEARCHABLE_PUBLIC_URL };
}

/** Writes the pod's Connect app into the server env. The client secret stays unset: a pod never exchanges a code. */
export function applyPodConnect(env: ServerEnv, pod: PodConfig): void {
  env.POD = true;
  env.ONE_CLIENT_ID = pod.clientId;
  env.ONE_CONNECT_KEY = pod.connectKey;
  env.ONE_CLIENT_SECRET = undefined;
  if (pod.publicUrl) env.PUBLIC_URL = pod.publicUrl.replace(/\/$/, "");
  env.ONE_REDIRECT_URI = `${env.PUBLIC_URL}/api/one/callback`;
}

/** The owner's row and its connect user reference, created or refreshed on every boot. */
export async function ensurePodOwner(deps: Deps, pod: PodConfig): Promise<void> {
  const { db } = deps;
  await db.insert(users).values({ id: POD_OWNER_ID }).onConflictDoNothing();
  const connectUserId = parseUserReference(pod.reference)!.connectUserId;
  await db.insert(connectUsers).values({ userId: POD_OWNER_ID, reference: pod.reference, connectUserId, clientId: pod.clientId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: connectUsers.userId, set: { reference: pod.reference, connectUserId, clientId: pod.clientId, updatedAt: new Date() } });
}

export async function podOwner(deps: Deps): Promise<UserRow | null> {
  const [row] = await deps.db.select().from(users).where(eq(users.id, POD_OWNER_ID)).limit(1);
  return row ?? null;
}

/** True when the pod's gate vouches for this request: it passed the password (header x-one-gate). */
export function gatePassed(env: ServerEnv, header: string | undefined): boolean {
  const token = env.GATE_TOKEN;
  if (!env.POD || !token || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** True when the bearer is the pod's internal token (One's own calls through its proxy). */
export function isInternalBearer(env: ServerEnv, header: string | undefined): boolean {
  const token = env.INTERNAL_TOKEN;
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  if (!env.POD || !token || !m) return false;
  const a = Buffer.from(m[1]!);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

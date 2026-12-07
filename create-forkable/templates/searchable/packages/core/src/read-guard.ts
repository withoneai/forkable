// Searchable only reads (E-07). Every live call is checked here before it reaches One, and every
// profile is checked on import, save, fork and the New source flow. An action is a read when:
//   - connect.manifest.json lists it with access "read" (the built-in packs and the AI calls), or
//   - One's catalog says GET, or POST with a search/query/list/find/graphql shape and no write verb
//     in its title (classifyAction, the same rule the New source flow uses).
// A GraphQL read may never carry a mutation. Anything we cannot check is refused (fail closed).
// The one write Searchable knows, the Gmail delete on the Access screen, runs on the Acme sample
// only and is answered by the sample, never sent (one.ts, routes/account.ts).

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import type { SearchProfile } from "./contract.js";
import type { CallCtx } from "./ctx.js";
import { catalogCache } from "./db/schema.js";
import { SearchError } from "./errors.js";
import { platformName } from "./platforms.js";

const WRITE_VERB = /\b(create|update|delete|remove|send|post a|add|insert|upsert|patch|put|merge|archive|move|cancel|bulk|import|upload|set|reply|forward|invite|mark|trash|modify)\b/i;
const LIST_WORD = /\b(list|search|query|get many|get all|export|incremental|retrieve .*s|recent|history|feed)\b/i;

/** Read-only and list-shaped, by method and title (SPEC 10.2 step 1). */
export function classifyAction(a: { title: string; method: string; path: string }): { listLike: boolean; readOnly: boolean } {
  const m = a.method.toUpperCase();
  const write = WRITE_VERB.test(a.title) && !LIST_WORD.test(a.title);
  const readOnly = !write && (m === "GET" || (m === "POST" && /search|query|list|graphql|find/i.test(`${a.title} ${a.path}`)));
  const listLike = readOnly && (LIST_WORD.test(a.title) || /s$/.test(a.path.replace(/\/$/, "").split("/").pop() ?? "")) && !/\{\{?[^}]+\}?\}$/.test(a.path);
  return { listLike, readOnly };
}

export class NotReadAction extends SearchError {
  constructor(public actionId: string, public platform: string, why: string) {
    super("not_read_only", `Searchable only reads. ${why}`, { actionId, platform });
  }
}

export interface ActionShape { method: string; path: string; title: string }

const MANIFEST = resolve(dirname(fileURLToPath(import.meta.url)), "../../../connect.manifest.json");
let manifestReads: Map<string, ActionShape> | null = null;
let manifestWrites: Set<string> | null = null;

function loadManifest(): void {
  if (manifestReads) return;
  manifestReads = new Map();
  manifestWrites = new Set();
  try {
    if (!existsSync(MANIFEST)) return;
    const m = JSON.parse(readFileSync(MANIFEST, "utf8")) as { actions?: { actionId?: string; access?: string; method?: string; path?: string; reason?: string; grant?: boolean }[] };
    for (const a of m.actions ?? []) {
      if (!a.actionId) continue;
      if (a.access === "read" && a.grant !== false) manifestReads.set(a.actionId, { method: (a.method ?? "GET").toUpperCase(), path: a.path ?? "", title: a.reason ?? "" });
      else manifestWrites.add(a.actionId);
    }
  } catch { /* a broken manifest only means fewer known reads; the catalog still decides */ }
}

/** Test hook: the manifest's known reads. */
export function knownReads(): ReadonlyMap<string, ActionShape> {
  loadManifest();
  return manifestReads!;
}

/** True when the body is a GraphQL mutation (or subscription): never a read. */
export function isGraphqlMutation(body: unknown): boolean {
  const q = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).query : typeof body === "string" ? body : undefined;
  if (typeof q !== "string") return false;
  const stripped = q.replace(/#[^\n]*/g, "").trim();
  return /^(mutation|subscription)\b/i.test(stripped) || /(^|[}\s])mutation\s*[({\w]/i.test(stripped);
}

const verdicts = new Map<string, { at: number; shape: ActionShape | null }>();
const VERDICT_TTL_MS = 6 * 3_600_000;

/** Method, path and title for an action, from the manifest, the catalog cache or One. Null when unknown. */
export async function actionShape(ctx: Pick<CallCtx, "db" | "oneConnect" | "userId" | "mode">, actionId: string, platform: string): Promise<ActionShape | null> {
  loadManifest();
  const known = manifestReads!.get(actionId);
  if (known) return known;
  const hit = verdicts.get(actionId);
  if (hit && Date.now() - hit.at < VERDICT_TTL_MS) return hit.shape;
  let shape: ActionShape | null = null;
  try {
    const rows = await ctx.db.select().from(catalogCache).where(eq(catalogCache.key, `actions2:${platform}`));
    const list = (rows[0]?.data ?? []) as { _id?: string; title?: string; method?: string; path?: string }[];
    const a = Array.isArray(list) ? list.find((x) => x._id === actionId) : undefined;
    if (a?.method) shape = { method: String(a.method).toUpperCase(), path: String(a.path ?? ""), title: String(a.title ?? "") };
    if (!shape) {
      const [k] = await ctx.db.select().from(catalogCache).where(eq(catalogCache.key, `knowledge:${actionId}`));
      const d = k?.data as Record<string, unknown> | undefined;
      if (d?.method) shape = { method: String(d.method).toUpperCase(), path: String(d.path ?? ""), title: String(d.title ?? "") };
    }
    if (!shape && ctx.mode === "connect" && ctx.oneConnect) {
      const d = (await ctx.oneConnect.getActionKnowledge(ctx.userId, actionId)) as unknown as Record<string, unknown>;
      if (d?.method) {
        shape = { method: String(d.method).toUpperCase(), path: String(d.path ?? ""), title: String(d.title ?? "") };
        await ctx.db.insert(catalogCache).values({ key: `knowledge:${actionId}`, data: d as object, fetchedAt: new Date() })
          .onConflictDoUpdate({ target: catalogCache.key, set: { data: d as object, fetchedAt: new Date() } }).catch(() => undefined);
      }
    }
  } catch {
    return null; // not cached: try again next call
  }
  if (shape) verdicts.set(actionId, { at: Date.now(), shape });
  return shape;
}

/** Why an action shape is not a read, or null when it is one. */
export function notReadReason(shape: ActionShape, body: unknown, platform: string): string | null {
  const name = platformName(platform);
  const isGraphql = /graphql/i.test(`${shape.path} ${shape.title}`);
  if (isGraphql && isGraphqlMutation(body)) return `This source sends a change to ${name} (a GraphQL mutation), so Searchable did not run it.`;
  if (!classifyAction(shape).readOnly) return `This source names an action that changes things in ${name} (${shape.method}${shape.title ? `, ${shape.title}` : ""}), so Searchable did not run it.`;
  return null;
}

/**
 * The call-time check (one.ts). Returns a NotReadAction to refuse, or null to go on.
 * `sample::` ids only exist in the sample world, which answers from files and changes nothing.
 */
export async function checkRead(ctx: Pick<CallCtx, "db" | "oneConnect" | "userId" | "mode">, input: { actionId: string; platform: string; body?: unknown }): Promise<NotReadAction | null> {
  if (input.actionId.startsWith("sample::")) return null;
  loadManifest();
  if (manifestWrites!.has(input.actionId) && !manifestReads!.has(input.actionId)) return new NotReadAction(input.actionId, input.platform, `That action changes things in ${platformName(input.platform)}, so Searchable did not run it.`);
  const known = manifestReads!.get(input.actionId);
  if (known) {
    // a manifest read is a read by review; only a GraphQL body can still turn it into a change
    return /graphql/i.test(known.path) && isGraphqlMutation(input.body) ? new NotReadAction(input.actionId, input.platform, `This source sends a change to ${platformName(input.platform)} (a GraphQL mutation), so Searchable did not run it.`) : null;
  }
  const shape = await actionShape(ctx, input.actionId, input.platform);
  if (!shape) return new NotReadAction(input.actionId, input.platform, `Searchable could not check that this ${platformName(input.platform)} action only reads, so it did not run it.`);
  const why = notReadReason(shape, input.body, input.platform);
  return why ? new NotReadAction(input.actionId, input.platform, why) : null;
}

/** Every request a profile makes, with where it sits and its body template. */
export function profileRequests(p: SearchProfile): { where: string; actionId: string; body: unknown }[] {
  const out: { where: string; actionId: string; body: unknown }[] = [];
  if (p.account?.request) out.push({ where: "account.request", actionId: p.account.request.actionId, body: p.account.request.body });
  let i = 0;
  for (let ps: { actionId: string; body?: unknown; next?: unknown } | undefined = p.partitions; ps; ps = ps.next as typeof ps) out.push({ where: i++ ? `partitions.next` : "partitions", actionId: ps.actionId, body: ps.body });
  out.push({ where: "list", actionId: p.list.actionId, body: p.list.body });
  if (p.hydrate) {
    out.push({ where: "hydrate.request", actionId: p.hydrate.request.actionId, body: p.hydrate.request.body });
    for (const [n, c] of (p.hydrate.children ?? []).entries()) out.push({ where: `hydrate.children[${n}].request`, actionId: c.request.actionId, body: c.request.body });
  }
  if (p.incremental.strategy === "delta" && p.incremental.bootstrap) out.push({ where: "incremental.bootstrap", actionId: p.incremental.bootstrap.actionId, body: p.incremental.bootstrap.body });
  return out;
}

/**
 * The save-time check (import, PUT, fork, New source). Plain messages, one per request that
 * is not a read. Unknown actions are refused too: a person can retry once the catalog answers.
 */
export async function profileWriteIssues(ctx: Pick<CallCtx, "db" | "oneConnect" | "userId" | "mode">, p: SearchProfile): Promise<{ where: string; actionId: string; message: string }[]> {
  const out: { where: string; actionId: string; message: string }[] = [];
  for (const r of profileRequests(p)) {
    if (r.actionId.startsWith("sample::") || r.actionId.startsWith("TBD:")) continue;
    const refused = await checkRead(ctx, { actionId: r.actionId, platform: p.platform, body: r.body });
    if (refused) out.push({ where: r.where, actionId: r.actionId, message: `${p.title || p.id}: ${refused.message}` });
  }
  return out;
}

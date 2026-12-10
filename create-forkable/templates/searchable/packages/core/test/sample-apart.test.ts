// E-43: the Acme sample shares tables with real people, so every statement that reads or writes a
// person's rows must say whose rows (user_id, or an id that already belongs to one person: a source,
// item, chunk, entity, thing, run, chat). This reads every SQL statement and Drizzle query in core,
// the server and the CLI and fails on one that does not. A statement that rightly spans people (the
// scheduler's tick, pruning, the import's emptiness check) is listed below with its reason.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const DIRS = ["packages/core/src", "server/src", "cli/src"];

const SQL_TABLES = ["items", "chunks", "entities", "entity_keys", "entity_links", "entity_matches", "identity_keys", "things", "thing_members", "consolidation_links", "classifications", "pending_embeddings", "chunk_embeddings", "item_changes", "sources", "runs", "raw_items", "source_cursors", "ledger", "rerank_scores", "self_addresses", "users", "item_errors", "chats", "chat_messages"];
const ORM_TABLES = ["items", "chunks", "entities", "entityKeys", "entityLinks", "entityMatches", "identityKeys", "things", "thingMembers", "consolidationLinks", "classifications", "pendingEmbeddings", "itemChanges", "sources", "runs", "rawItems", "sourceCursors", "ledger", "rerankScores", "selfAddresses", "users", "itemErrors", "chats", "chatMessages", "savedSearches", "recentSearches", "profileDrafts", "oauthTokens", "settings"];
/** Keyed: names the person, or an id one person owns, or a WHERE built elsewhere from `i.user_id = ...`. */
const KEYED_SQL = /user_id|userId|(entity|thing)_id\s*=\s*\$\{|source_id\s*=|sourceId|item_id\s*=\s*\$|chunk_id\s*=|\bid\s*=\s*\$\{|id = any|id in \(|\$\{(where|base|filters\.where|countWhere|others\.where|candidateWhere)\}/i;
const KEYED_ORM = /userId|\.id\b|sourceId|itemId|chunkId|entityId|thingId|clientId|tokenHash|\bid\)|runId|eq\(\w+\.id|inArray|chatId|sessionId/;

/** Reviewed statements that rightly span people. [file, a piece of the statement, why] */
const SPANS: [string, string, string][] = [
  ["packages/core/src/consolidate/deals.ts", "insert into entity_links", "links an item this person owns to a company picked from their own entities"],
  ["packages/core/src/data/portable.ts", "(select count(*) from users) + (select count(*) from items)", "import refuses any database that holds anyone's data"],
  ["packages/core/src/db/client.ts", "first_seen_at is null", "one-time column backfill after a migration"],
  ["packages/core/src/search/entity-items.ts", "from (${linked(ids)})", "entity ids the caller already checked are the person's"],
  ["packages/core/src/search/hybrid.ts", "exists (select 1 from entity_links", "a fragment inside a WHERE that starts with i.user_id"],
  ["packages/core/src/search/hybrid.ts", "not exists (select 1 from entity_links", "a fragment inside a WHERE that starts with i.user_id"],
  ["packages/core/src/search/hybrid.ts", "(i.source_id, i.group_key) in", "pairs from the person's own result rows"],
  ["server/src/oauth.ts", "familyId", "revokes one sign-in's token family"],
  ["server/src/connect.ts", ".from(users).where(and(eq(users.oneUserId, oneUserId!), real))", "the sign-in's account lookup by One user id, across people by design (audit 6.2 #4); real excludes the sample"],
  ["server/src/connect.ts", ".from(users).where(and(eq(users.email, email), real))", "only names an older email-only account in the log, never merges (audit 6.2 #4)"],
  ["server/src/routes/sources.ts", ".delete(itemErrors).where(where)", "where names the person's source"],
  ["server/src/scheduler.ts", ".from(sources) .where(and(lte(sources.nextRunAt", "the tick picks due sources; each run is one source of one person"],
  ["server/src/scheduler.ts", ".from(runs) .where(and(eq(runs.outcome, \"running\")", "boot: runs a crash left open"],
  ["server/src/scheduler.ts", ".from(sources) .where(and(eq(sources.status, \"syncing\")", "boot: sources a crash left syncing"],
  ["server/src/scheduler.ts", ".delete(oauthTokens)", "expired tokens"],
  ["server/src/scheduler.ts", ".delete(ledger)", "ledger rows past 90 days"],
];

function files(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { if (!/^(node_modules|dist|migrations|migrations-local|sample)$/.test(f)) files(p, out); }
    else if (f.endsWith(".ts") && !f.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

function statements(src: string): { at: number; text: string; kind: "sql" | "orm" }[] {
  const out: { at: number; text: string; kind: "sql" | "orm" }[] = [];
  const re = /sql`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let i = m.index + 4, depth = 0;
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === "$" && src[i + 1] === "{") { depth++; i++; continue; }
      if (c === "}" && depth > 0) { depth--; continue; }
      if (c === "`" && depth === 0) break;
    }
    out.push({ at: m.index, text: src.slice(m.index, i), kind: "sql" });
  }
  const orm = new RegExp(`\\.(from|update|delete)\\((${ORM_TABLES.join("|")})\\)`, "g");
  while ((m = orm.exec(src))) {
    const end = src.indexOf(";", m.index);
    out.push({ at: m.index, text: src.slice(m.index, end < 0 ? m.index + 600 : Math.min(end, m.index + 700)), kind: "orm" });
  }
  return out;
}

describe("the sample stays apart from real people (E-43)", () => {
  it("every statement on a person's tables says whose rows", () => {
    const loose: string[] = [];
    for (const dir of DIRS) for (const f of files(join(ROOT, dir))) {
      const rel = relative(ROOT, f);
      const src = readFileSync(f, "utf8");
      for (const s of statements(src)) {
        const flat = s.text.replace(/\s+/g, " ");
        if (s.kind === "sql") {
          if (!/\b(select|update|delete|insert)\b/i.test(flat)) continue;
          if (!SQL_TABLES.some((t) => new RegExp(`\\b(from|join|update|into)\\s+${t}\\b`, "i").test(flat))) continue;
          if (KEYED_SQL.test(flat)) continue;
        } else if (KEYED_ORM.test(flat)) continue;
        if (SPANS.some(([file, piece]) => rel === file && flat.includes(piece))) continue;
        loose.push(`${rel}:${src.slice(0, s.at).split("\n").length}: ${flat.slice(0, 160)}`);
      }
    }
    assert.deepEqual(loose, [], `Statements that do not say whose rows they touch. Key them by user_id (or an id the person owns), or list them in SPANS with the reason:\n${loose.join("\n")}`);
  });

  it("every reviewed exception still exists (the list does not go stale)", () => {
    const stale = SPANS.filter(([file, piece]) => {
      try { return !readFileSync(join(ROOT, file), "utf8").replace(/\s+/g, " ").includes(piece); } catch { return true; }
    });
    assert.deepEqual(stale.map((s) => `${s[0]}: ${s[1]}`), []);
  });
});

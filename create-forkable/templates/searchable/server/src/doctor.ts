// The deep health check (E-29): `GET /api/health?deep=1`, on this computer only. What `searchable doctor`
// prints when Searchable is running, and what an agent's setup can call.

import { eq } from "drizzle-orm";
import { databaseChecks, dbSchema, doctorReport, embeddedPostgresCheck, homeChecks, pgliteCheck, nodeCheck, otherServerOnHome, platformName, semanticStatus, type DoctorCheck, type DoctorReport } from "@searchable/core";
import { connectModeOf } from "./config.js";
import type { Deps } from "./deps.js";

const { sources, users } = dbSchema;

export async function deepHealth(deps: Deps): Promise<DoctorReport & { version: string }> {
  const checks: DoctorCheck[] = [nodeCheck()];
  checks.push(...await databaseChecks(deps.db));
  if (deps.dbInfo.kind === "pglite") { checks.push(...homeChecks(deps.env.HOME, { engine: "pglite" })); checks.push(pgliteCheck(deps.dbInfo.dataDir)); }
  else if (deps.dbInfo.kind === "embedded") { checks.push(...homeChecks(deps.env.HOME)); checks.push(embeddedPostgresCheck(deps.env.HOME)); }
  else checks.push({ id: "database_where", label: "Database", status: "info", detail: `Your own Postgres (${deps.dbInfo.url})` });
  const other = otherServerOnHome(deps.env.HOME);
  if (other) checks.push({ id: "second_server", label: "Two copies of Searchable", status: "fail", detail: `Another Searchable (pid ${other.pid}) also runs on ${deps.env.HOME}. Two servers on one folder share one database and get in each other's way.`, fix: `Stop one of them (kill ${other.pid}), or give the second its own SEARCHABLE_HOME and ports.` });
  checks.push({ id: "port", label: "Address", status: "info", detail: `http://localhost:${deps.env.PORT}${deps.dbInfo.port ? `, database on port ${deps.dbInfo.port}` : ""}` });

  const mode = connectModeOf(deps.env);
  const signIn = !!deps.oneConnect;
  checks.push(mode === "off"
    ? { id: "connect", label: "Sign in with One", status: "info", detail: "Off (SEARCHABLE_CONNECT=off), so only the Acme sample works.", fix: "Remove SEARCHABLE_CONNECT=off to sign in on Searchable's own Connect app." }
    : signIn
      ? { id: "connect", label: "Sign in with One", status: "ok", detail: mode === "default" ? "on Searchable's own Connect app (default). Every person counts against the One plan of that app's owner." : mode === "pod" ? "pod owner" : "on your own Connect app" }
      : mode === "own"
        ? { id: "connect", label: "Sign in with One", status: "warn", detail: "Your own Connect app is not finished, so only the Acme sample works.", fix: "Run pnpm connect in the Searchable folder, then paste the two secrets at /setup/connect. Or unset SEARCHABLE_CONNECT to use Searchable's own app." }
        : { id: "connect", label: "Sign in with One", status: "warn", detail: "Searchable's own Connect app is not set: connect-broker/public.json is missing.", fix: "Restore connect-broker/public.json from upstream, or run pnpm connect to make your own app." });

  const rows = await deps.db.select({ id: sources.id, userId: sources.userId, platform: sources.platform, label: sources.connectionLabel, status: sources.status, nextRunAt: sources.nextRunAt, lastError: sources.lastError, mode: sources.mode })
    .from(sources).innerJoin(users, eq(users.id, sources.userId)).where(eq(users.isSample, false));
  if (!rows.length) checks.push({ id: "sources", label: "Sources", status: "info", detail: "No sources of a signed-in person yet." });
  const byStatus = new Map<string, number>();
  for (const r of rows) byStatus.set(r.status, (byStatus.get(r.status) ?? 0) + 1);
  if (rows.length) checks.push({ id: "sources", label: "Sources", status: "info", detail: [...byStatus].map(([s, n]) => `${n} ${s}`).join(", ") });
  for (const r of rows.filter((x) => ["auth_needed", "grant_blocked", "error", "rate_limited", "degraded"].includes(x.status))) {
    const name = `${platformName(r.platform)}, ${r.label}`;
    const next = r.nextRunAt ? ` Tries again at ${r.nextRunAt.toISOString()}.` : "";
    const fix = r.status === "auth_needed" ? "Sign in with One again, or reconnect it in One; Searchable retries by itself." : r.status === "grant_blocked" ? "Allow it for Searchable in One; Searchable notices within 10 minutes." : r.status === "rate_limited" ? "Nothing to do; it waits and tries again." : "Open it in Settings, Sources to see what happened, then Try again.";
    checks.push({ id: `source_${r.id}`, label: name, status: r.status === "rate_limited" ? "info" : "warn", detail: `${r.status}${r.lastError?.code ? ` (${r.lastError.code})` : ""}.${next}`, fix });
  }

  const people = [...new Set(rows.map((r) => r.userId))];
  for (const u of people) {
    const st = await semanticStatus(deps.ctx, u).catch(() => null);
    if (!st) continue;
    checks.push(st.semantic
      ? { id: `meaning_${u}`, label: "Search by meaning", status: "ok", detail: `on (${st.model})${st.pending ? `, ${st.pending} pieces waiting` : ""}` }
      : { id: `meaning_${u}`, label: "Search by meaning", status: st.reason === "keyword_mode" ? "info" : "warn", detail: `off: ${st.message ?? st.reason}${st.pending ? ` ${st.pending} pieces wait.` : ""}`, fix: st.reason === "not_in_grant" ? `Connect ${st.platform ? platformName(st.platform) : "an embedding provider"} in One and allow it for Searchable.` : undefined });
  }
  return { ...doctorReport(checks), version: deps.version };
}

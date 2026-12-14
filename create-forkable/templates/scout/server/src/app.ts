import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { checkConnectField, CONNECT_FIELDS, type ConnectFieldName } from "./connect-fields.js";
import { activeDefault, connectMode, creator, forgetSignIn, isConfigured, missing, profileOf, redirectUri, reloadConnect, resolved, signInLive, store } from "./connect.js";
import type { ConnectName } from "./connect-store.js";
import { ENGINES, aiStatus, askJson, claudeHealth, setEngine, type EngineId } from "./claude.js";
import { PORT, ROOT, UI_URL, VERSION, connectEnv } from "./config.js";
import { one, q } from "./db.js";
import { connections, getOneConnect, titleOf } from "./one.js";
import { benchedReason, clearBench, JOB_LABELS, JOBS, type Job } from "./engine/apps.js";
import { DRAFT_SYSTEM, draftUser, type Draft } from "./engine/prompts.js";
import { findPeopleFor, newId, startFill, startRun, stopRun, stageOf, type HuntRow } from "./engine/run.js";
import { KNOWN, MANUAL_TYPES, MAX_AI_COLUMNS, TYPES, IDEAS_SYSTEM, aiColumns, cleanValue, columnsOf, dropCells, slug, type Column, type ColumnType, type Extra, type KnownField } from "./engine/columns.js";
import { dataRoutes, trashColumn } from "./data.js";
import { extraRoutes } from "./extras.js";
import { mailRoutes } from "./mail.js";
import { crmRoutes } from "./crm.js";
import { playbookRoutes } from "./playbook.js";
import { addItem } from "./engine/learn.js";
import { chatRoutes } from "./chat.js";
import { adopt } from "./owners.js";
import { sampleRoutes } from "./demo.js";
import { AGENTS, agentStatus, handleMcp, installAgent, mintToken, pkceOk, sha, tokenName, userForToken, type Agent } from "./mcp.js";

type Env = { Variables: { sid: string; bearer: string | null } };
export const app = new Hono<Env>();
const SID = "scout_sid";

app.onError((err, c) => {
  const status = (err as { status?: number }).status ?? 500;
  return c.json({ error: { message: err.message } }, status as 400);
});
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

// Only this computer: the server listens on 127.0.0.1, and refuses other Host headers (DNS rebinding).
const LOCAL = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
app.use("*", async (c, next) => {
  const host = (c.req.header("host") ?? "").replace(/:\d+$/, "");
  if (!LOCAL.has(host)) return c.json({ error: { message: "Scout answers only on this computer." } }, 403);
  await next();
});

// The CLI and AI apps send a Scout token; the browser has its cookie.
app.use("*", async (c, next) => {
  const auth = c.req.header("authorization");
  c.set("bearer", auth?.startsWith("Bearer ") ? auth.slice(7).trim() : null);
  if (!c.get("bearer") && (c.req.path.startsWith("/api/") || c.req.path.startsWith("/cli/"))) {
    let sid = getCookie(c, SID);
    if (!sid || !/^[A-Za-z0-9_-]{16,80}$/.test(sid)) {
      sid = newId("sid").replace("sid_", "s") + newId("x").slice(2);
      setCookie(c, SID, sid, { httpOnly: true, sameSite: "Lax", path: "/", maxAge: 400 * 86400 });
    }
    c.set("sid", sid);
  }
  await next();
});

// The sample hunt (demo.ts): answers for the sample user before any route below can reach One.
sampleRoutes(app);

/** This browser's user, created on first need. */
async function userFor(c: Context<Env>): Promise<string> {
  const sid = c.get("sid");
  if (!sid) throw fail(401, "Sign in first.");
  const row = await one<{ user_id: string }>("select user_id from sessions where sid = $1", [sid]);
  if (row) return row.user_id;
  const id = newId("usr");
  await q("insert into users (id) values ($1) on conflict do nothing", [id]);
  await q("insert into sessions (sid, user_id) values ($1,$2) on conflict (sid) do update set user_id = excluded.user_id", [sid, id]);
  return id;
}

/** This browser's user if it has one. Looking never makes a new one: only signing in does. */
async function sessionUser(c: Context<Env>): Promise<string | null> {
  const sid = c.get("sid");
  if (!sid) return null;
  return (await one<{ user_id: string }>("update sessions set last_seen_at = now() where sid = $1 returning user_id", [sid]))?.user_id ?? null;
}

/** Why this browser's last sign-in on Scout's own app ended, when One ended it. */
async function endedNote(c: Context<Env>): Promise<string | null> {
  const dc = activeDefault();
  const sid = c.get("sid");
  if (!dc || !sid) return null;
  const row = await one<{ user_id: string }>("select user_id from sessions where sid = $1", [sid]);
  return row ? dc.store.ended(row.user_id).catch(() => null) : null;
}

async function signedIn(c: Context<Env>): Promise<string | null> {
  const bearer = c.get("bearer");
  if (bearer) return userForToken(bearer);
  const uid = await sessionUser(c);
  if (!uid) return null;
  // signed in only on the Connect app Scout runs now (a sign-in from another app, or the retired hosted one, asks again)
  return (await signInLive(uid)) ? uid : null;
}
async function requireUser(c: Context<Env>): Promise<string> {
  const u = await signedIn(c);
  if (!u) throw fail(401, c.get("bearer") ? "That Scout sign-in is no longer valid. Run scout login." : "Sign in with One first.");
  return u;
}

function localOnly(c: Context<Env>) {
  const host = (c.req.header("host") ?? "").replace(/:\d+$/, "");
  if (!LOCAL.has(host)) throw fail(403, "Setup answers only on this computer.");
}

// ---------- health and me ----------

app.get("/api/health", (c) => c.json({ ok: true, app: "scout", version: VERSION }));

app.get("/api/me", async (c) => {
  const uid = await signedIn(c);
  const user = uid ? await one<{ id: string; name: string | null; email: string | null; avatar_url: string | null }>("select id, name, email, avatar_url from users where id = $1", [uid]) : null;
  return c.json({
    signedIn: !!uid,
    user: user ? { name: user.name, email: user.email, avatarUrl: user.avatar_url } : null,
    // configured: Sign in with One works now (Scout's own app needs nothing; your own app once complete)
    connect: { configured: !!getOneConnect() },
    // default: Scout's own Connect app; own: yours (pnpm connect); off: SCOUT_CONNECT=off
    mode: connectMode(),
    // npx @krishp/scout (the packed build), as opposed to a copy of the repo
    packaged: !!process.env.SCOUT_UI_DIST,
    // One ended this browser's last sign-in (revoked, or 30 days unused): said once on the sign-in screen
    signInNote: uid ? null : await endedNote(c),
    claude: claudeHealth().ok,
    claudeIssue: claudeHealth().issue,
    ai: { id: claudeHealth().id, name: claudeHealth().name },
  });
});

// ---------- your AI: Claude Code, Codex or Gemini CLI, on this computer ----------

app.get("/api/ai", (c) => c.json(aiStatus()));
app.post("/api/ai", async (c) => {
  localOnly(c);
  const { engine } = (await c.req.json()) as { engine?: string };
  if (!engine || !(engine in ENGINES)) throw fail(400, "Pick Claude Code, Codex or Gemini CLI.");
  setEngine(engine as EngineId);
  return c.json(aiStatus());
});

app.post("/api/signout", async (c) => {
  const uid = await sessionUser(c);
  // Signing out forgets this browser and the app sign-in. Your hunts stay: signing in again with
  // the same One account brings them back.
  if (uid) {
    await forgetSignIn(uid);
    await q("delete from sessions where sid = $1", [c.get("sid")]);
  }
  deleteCookie(c, SID, { path: "/" });
  return c.json({ ok: true });
});

// ---------- Connect setup (local only) ----------

function setupStatus() {
  const stored = store.status();
  const env = connectEnv();
  const cr = creator.get();
  return {
    // configured: your own app is complete (Scout's own app needs no setup and is not shown here)
    configured: isConfigured(),
    mode: connectMode(),
    hasApp: !!resolved.ONE_CLIENT_ID,
    redirectUri: redirectUri(),
    storage: store.preferred,
    missing: missing(),
    fields: CONNECT_FIELDS.map((f) => {
      const inEnv = env[f.name as keyof typeof env];
      const e = stored[f.name as ConnectName];
      return { name: f.name, label: f.label, secret: f.secret, required: f.required, where: f.where, placeholder: f.placeholder,
        saved: !!(inEnv || e), from: inEnv ? "env" : e?.where ?? null, last4: inEnv ? String(inEnv).slice(-4) : e?.hint ?? null };
    }),
    create: {
      state: cr.phase === "idle" ? "idle" : cr.phase === "done" ? "approved" : cr.phase === "failed" ? "failed" : "waiting",
      approvalUrl: cr.link, message: cr.error?.message ?? (cr.phase === "done" ? "Approved. Paste the client secret and the Connect key from that page." : null),
      outcome: cr.outcome,
    },
  };
}

app.get("/api/setup/connect", async (c) => { localOnly(c); await reloadConnect(); return c.json(setupStatus()); });

app.post("/api/setup/connect", async (c) => {
  localOnly(c);
  const body = (await c.req.json().catch(() => ({}))) as Partial<Record<ConnectFieldName, string>>;
  const values: Partial<Record<ConnectName, string>> = {};
  const errors: Record<string, string> = {};
  for (const f of CONNECT_FIELDS) {
    const raw = body[f.name];
    if (typeof raw !== "string" || !raw.trim()) continue;
    const chk = checkConnectField(f.name, raw);
    if (!chk.ok) errors[f.name] = chk.message;
    else values[f.name] = raw.trim();
  }
  if (Object.keys(errors).length) return c.json({ error: { message: "Some values are not in the right format.", fields: errors } }, 400);
  if (!Object.keys(values).length) throw fail(400, "Nothing to save.");
  await store.set({ ...values, ONE_REDIRECT_URI: redirectUri() });
  await reloadConnect();
  return c.json(setupStatus());
});

app.post("/api/setup/connect/create", async (c) => { localOnly(c); await creator.start(); return c.json(setupStatus()); });
app.get("/api/setup/connect/create", async (c) => { localOnly(c); await reloadConnect(); return c.json(setupStatus()); });
app.delete("/api/setup/connect/create", (c) => { localOnly(c); creator.cancel(); return c.json(setupStatus()); });
app.delete("/api/setup/connect/:name", async (c) => {
  localOnly(c);
  const f = CONNECT_FIELDS.find((x) => x.name === c.req.param("name"));
  if (!f) throw fail(400, "Not a Connect setting.");
  await store.remove([f.name]);
  await reloadConnect();
  return c.json(setupStatus());
});

// ---------- Sign in with One ----------

app.get("/api/one/authorize", async (c) => {
  const oc = getOneConnect();
  if (!oc) return c.redirect(`${UI_URL}/setup/connect`, 302);
  await userFor(c);
  const r = await oc.startAuthorization({ returnTo: "/app" });
  setCookie(c, r.cookie.name, r.cookie.value, { httpOnly: true, secure: r.cookie.options.secure, sameSite: "Lax", maxAge: r.cookie.options.maxAge, path: r.cookie.options.path });
  return c.redirect(r.redirectUrl, 302);
});

app.get("/api/one/callback", async (c) => {
  const oc = getOneConnect();
  if (!oc) return c.redirect(`${UI_URL}/start?one_connect=error`, 302);
  const uid = await userFor(c);
  const result = await oc.completeAuthorization({ userId: uid, url: c.req.url, getCookie: (n) => getCookie(c, n) });
  if (result.clearCookieName) deleteCookie(c, result.clearCookieName, { path: "/" });
  if (result.outcome === "connected") {
    clearBench(uid);
    try {
      const p = await profileOf(oc, uid);
      await q("update users set name = coalesce($2, name), email = coalesce($3, email), avatar_url = coalesce($4, avatar_url) where id = $1", [uid, p.name, p.email, p.avatar]);
      await adopt(uid, p.oneUserId);
    } catch (e) { console.error("[scout] sign-in profile:", (e as Error).message); }
    return c.redirect(`${UI_URL}/app`, 302);
  }
  return c.redirect(`${UI_URL}/start?one_connect=${result.outcome}`, 302);
});

// ---------- sources: what is connected, and what Scout uses each for ----------

app.get("/api/sources", async (c) => {
  const uid = await requireUser(c);
  const conns = await connections(uid).catch(() => []);
  const used = (await q<{ key: string; n: string; last: Date }>("select connection_key as key, count(*) n, max(at) last from calls where user_id = $1 group by connection_key", [uid])).rows;
  const jobs = Object.keys(JOBS) as Job[];
  const asked = askedApps();
  return c.json({
    asked: asked.map((p) => ({ platform: p, title: titleOf(p), connected: conns.some((x) => x.platform === p), jobs: jobs.filter((j) => (JOBS[j] as readonly string[]).includes(p)).map((j) => JOB_LABELS[j]) })),
    apps: conns.map((x) => ({
      access: x.access, account: x.account, key4: x.key.slice(-4),
      platform: x.platform, title: conns.filter((y) => y.platform === x.platform).length > 1 ? `${x.title} · ${x.key.slice(-4)}` : x.title,
      jobs: jobs.filter((j) => (JOBS[j] as readonly string[]).includes(x.platform)).map((j) => JOB_LABELS[j]),
      calls: Number(used.find((u) => u.key === x.key)?.n ?? 0), lastUsed: used.find((u) => u.key === x.key)?.last ?? null,
      paused: benchedReason(uid, x.platform, [x.key]),
    })),
    jobs: jobs.map((j) => ({ job: j, label: JOB_LABELS[j], app: (JOBS[j] as readonly string[]).find((p) => conns.some((x) => x.platform === p) && !benchedReason(uid, p)) ?? null, options: [...JOBS[j]].map(titleOf) })),
    manageUrl: "https://app.withone.ai/connections",
  });
});

/** The apps one.connect.ts asks for (empty when it asks for everything). */
function askedApps(): string[] {
  try {
    // Comments may mention other settings (e.g. ask: "everything"); read only the code.
    const src = readFileSync(resolve(ROOT, "one.connect.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    if (/ask:\s*["']everything["']/.test(src)) return [];
    const block = src.slice(src.indexOf("ask:"));
    return [...block.matchAll(/["']?([a-z0-9-]+)["']?\s*:\s*\{\s*access/g)].map((m) => m[1]!);
  } catch { return []; }
}

// ---------- hunts ----------

app.post("/api/hunts/draft", async (c) => {
  await requireUser(c);
  const { prompt } = (await c.req.json()) as { prompt?: string };
  if (!prompt?.trim()) throw fail(400, "Say who you want to find.");
  const d = await askJson<Draft>(DRAFT_SYSTEM, draftUser(prompt.trim()), "sonnet");
  return c.json({ draft: { ...d, prompt: prompt.trim() } });
});

app.get("/api/hunts", async (c) => {
  const uid = await requireUser(c);
  const rows = (await q(`select h.*, (select count(*) from companies where hunt_id = h.id and status = 'passed') passed,
    (select count(*) from people where hunt_id = h.id and email is not null) emails from hunts h where user_id = $1 and deleted_at is null order by created_at desc`, [uid])).rows;
  return c.json({ hunts: rows.map((r) => ({ ...r, columns: columnsOf(r as unknown as HuntRow) })) });
});

app.post("/api/hunts", async (c) => {
  const uid = await requireUser(c);
  const b = (await c.req.json()) as Partial<Draft> & { maxCompanies?: number; leaveOut?: string[]; competitors?: string[]; findPhones?: boolean };
  if (!b.prompt?.trim()) throw fail(400, "Say who you want to find.");
  const id = newId("hunt");
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(String).map((s) => s.trim()).filter(Boolean) : []);
  const must = arr(b.mustHaves);
  const labels = arr(b.mustLabels);
  const provider = b.provider && typeof b.provider.label === "string" && Array.isArray(b.provider.known)
    ? { label: b.provider.label.slice(0, 40), question: String(b.provider.question ?? "").slice(0, 300),
        known: b.provider.known.filter((k) => k && typeof k.name === "string").slice(0, 40).map((k) => ({ name: k.name.slice(0, 60), domains: arr(k.domains).map((d) => d.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)).slice(0, 6) })) }
    : null;
  const extract = (Array.isArray(b.extract) ? b.extract : []).filter((e) => e && typeof e.label === "string" && typeof e.question === "string").slice(0, 3).map((e) => ({ label: e.label.slice(0, 40), question: e.question.slice(0, 300) }));
  await q(`insert into hunts (id, user_id, name, prompt, countries, stages, employees_min, employees_max, must_haves, nice_to_haves, titles, leave_out, queries, max_companies, must_labels, provider, extract, page_hints)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [id, uid, (b.name || "New hunt").slice(0, 60), b.prompt.trim(), arr(b.countries), arr(b.stages), b.employeesMin ?? null, b.employeesMax ?? null,
     must, arr(b.niceToHaves), arr(b.titles), arr(b.leaveOut), arr(b.queries).slice(0, 6), Math.max(5, Math.min(100, b.maxCompanies ?? 25)),
     must.map((m, i) => labels[i] || m.split(/\s+/).slice(0, 3).join(" ")), provider ? JSON.stringify(provider) : null, JSON.stringify(extract), arr(b.pageHints).map((h) => h.toLowerCase()).slice(0, 4)]);
  if (b.findPhones) await q("update hunts set find_phones = true where id = $1", [id]);
  // Competitors typed on New hunt go to your Playbook: kept out of this hunt and every later one.
  for (const name of arr(b.competitors).slice(0, 40)) await addItem(uid, "competitor", name, { source: "From New hunt" });
  const runId = await startRun(uid, id);
  return c.json({ id, runId });
});

/** Deleting a hunt moves it to Recently deleted for 30 days (Your data), with everything in it. */
app.delete("/api/hunts/:id", async (c) => {
  const uid = await requireUser(c);
  const running = await one<{ id: string }>("select id from runs where hunt_id = $1 and status = 'running' limit 1", [c.req.param("id")]);
  if (running) stopRun(running.id);
  await q("update hunts set deleted_at = now() where id = $1 and user_id = $2", [c.req.param("id"), uid]);
  return c.json({ ok: true });
});

app.post("/api/hunts/:id/run", async (c) => {
  const uid = await requireUser(c);
  const h = await one("select id from hunts where id = $1 and user_id = $2", [c.req.param("id"), uid]);
  if (!h) throw fail(404, "No such hunt.");
  const b = (await c.req.json().catch(() => ({}))) as { size?: number };
  return c.json({ runId: await startRun(uid, c.req.param("id"), typeof b.size === "number" ? b.size : undefined) });
});

app.post("/api/hunts/:id/people", async (c) => {
  const uid = await requireUser(c);
  const h = await one("select id from hunts where id = $1 and user_id = $2", [c.req.param("id"), uid]);
  if (!h) throw fail(404, "No such hunt.");
  const b = (await c.req.json().catch(() => ({}))) as { companyIds?: string[] };
  return c.json({ runId: await findPeopleFor(uid, c.req.param("id"), b.companyIds ?? null) });
});

// ---------- your columns ----------

async function huntOf(uid: string, id: string): Promise<HuntRow> {
  const h = await one<HuntRow>("select * from hunts where id = $1 and user_id = $2 and deleted_at is null", [id, uid]);
  if (!h) throw fail(404, "No such hunt.");
  return h;
}
const saveColumns = (id: string, cols: Column[]) => q("update hunts set columns = $2, column_ideas = null where id = $1", [id, JSON.stringify(cols)]);
const cleanType = (t: unknown): ColumnType => (TYPES.includes(t as ColumnType) ? (t as ColumnType) : "text");
const cleanOptions = (o: unknown) => [...new Set((Array.isArray(o) ? o : []).map((x) => String(x).trim().slice(0, 40)).filter(Boolean))].slice(0, 20);

/** Add a column: an "already known" one shows at once; an AI one starts filling every company now. */
app.post("/api/hunts/:id/columns", async (c) => {
  const uid = await requireUser(c);
  const h = await huntOf(uid, c.req.param("id"));
  const b = (await c.req.json()) as { known?: string; label?: string; question?: string; type?: string; options?: string[]; manual?: boolean; fill?: "all" | "try5" | "new" | "none" };
  const cols = columnsOf(h);
  let col: Column;
  if (b.known) {
    const k = KNOWN[b.known as KnownField];
    if (!k) throw fail(400, "Unknown column.");
    if (cols.some((x) => x.known === b.known)) throw fail(400, `${k.label} is already a column.`);
    col = { id: `k_${b.known}`, label: k.label, question: k.question, type: k.type, known: b.known as KnownField };
  } else {
    const label = (b.label ?? "").trim().slice(0, 40), question = (b.question ?? "").trim().slice(0, 300);
    const type = cleanType(b.type);
    const manual = !!b.manual || MANUAL_TYPES.includes(type);
    const options = cleanOptions(b.options);
    if (!label) throw fail(400, "Give the column a name.");
    if (!manual && question.length < 6) throw fail(400, "Write the question Scout should answer for every company.");
    if ((type === "select" || type === "multi_select") && options.length < 2) throw fail(400, "Give at least two options to choose from.");
    if (!manual && aiColumns(cols).length >= MAX_AI_COLUMNS) throw fail(400, `A hunt can have ${MAX_AI_COLUMNS} columns your AI fills. Delete one first.`);
    if (cols.some((x) => x.label.toLowerCase() === label.toLowerCase())) throw fail(400, `There is already a column called ${label}.`);
    let id = `c_${slug(label)}`;
    while (cols.some((x) => x.id === id)) id = `${id}_2`;
    col = { id, label, question: manual ? "" : question, type, ...(options.length ? { options } : {}), ...(manual ? { manual: true } : {}), ...(b.fill === "try5" || b.fill === "new" ? { fillFrom: new Date().toISOString() } : {}) };
  }
  await saveColumns(h.id, [...cols, col]);
  await q("update hunts set hidden_cols = array_remove(hidden_cols, $2) where id = $1", [h.id, `col:${col.id}`]);
  if (col.known || col.manual || b.fill === "new" || b.fill === "none") return c.json({ column: col, runId: null, queued: false });
  if (b.fill === "try5") {
    const five = (await q<{ id: string }>("select id from companies where hunt_id = $1 and status in ('passed','unclear') order by fit desc nulls last limit 5", [h.id])).rows.map((r) => r.id);
    return c.json({ column: col, ...(await startFill(uid, h.id, [col.id], false, { companyIds: five })) });
  }
  const r = await startFill(uid, h.id, [col.id], false);
  return c.json({ column: col, ...r });
});

/** Rename a column, or change its question (which empties it and fills it again). */
app.patch("/api/hunts/:id/columns/:col", async (c) => {
  const uid = await requireUser(c);
  const h = await huntOf(uid, c.req.param("id"));
  const cols = columnsOf(h);
  const i = cols.findIndex((x) => x.id === c.req.param("col"));
  if (i < 0) throw fail(404, "No such column.");
  const b = (await c.req.json()) as { label?: string; question?: string; type?: string; options?: string[]; fill?: "all" | "try5" | "new" | "none" };
  const old = cols[i]!;
  const next: Column = { ...old, label: (b.label ?? old.label).trim().slice(0, 40) || old.label };
  if (!old.known && !old.manual) {
    next.question = (b.question ?? old.question).trim().slice(0, 300) || old.question; next.type = b.type ? cleanType(b.type) : old.type;
    if (b.options) next.options = cleanOptions(b.options);
    if (b.fill === "try5" || b.fill === "new") next.fillFrom = new Date().toISOString(); else if (b.fill === "all") next.fillFrom = null;
  }
  if (cols.some((x, j) => j !== i && x.label.toLowerCase() === next.label.toLowerCase())) throw fail(400, `There is already a column called ${next.label}.`);
  cols[i] = next;
  await saveColumns(h.id, cols);
  const refill = !old.known && !old.manual && (next.question !== old.question || next.type !== old.type || JSON.stringify(next.options ?? []) !== JSON.stringify(old.options ?? []));
  if (!refill) return c.json({ column: next, runId: null, queued: false });
  await dropCells(h.id, old, true);
  if (b.fill === "new" || b.fill === "none") return c.json({ column: next, runId: null, queued: false });
  if (b.fill === "try5") {
    const five = (await q<{ id: string }>("select id from companies where hunt_id = $1 and status in ('passed','unclear') order by fit desc nulls last limit 5", [h.id])).rows.map((r) => r.id);
    return c.json({ column: next, ...(await startFill(uid, h.id, [next.id], false, { companyIds: five })) });
  }
  return c.json({ column: next, ...(await startFill(uid, h.id, [next.id], false)) });
});

app.delete("/api/hunts/:id/columns/:col", async (c) => {
  const uid = await requireUser(c);
  const h = await huntOf(uid, c.req.param("id"));
  const cols = columnsOf(h);
  const col = cols.find((x) => x.id === c.req.param("col"));
  if (!col) throw fail(404, "No such column.");
  // Recently deleted keeps it, values and all, for 30 days.
  await trashColumn(uid, h.id, col);
  await saveColumns(h.id, cols.filter((x) => x.id !== col.id));
  if (!col.known) await dropCells(h.id, col);
  return c.json({ ok: true });
});

/** Fill a column's empty cells again, including ones an earlier pass could not answer. */
app.post("/api/hunts/:id/columns/:col/fill", async (c) => {
  const uid = await requireUser(c);
  const h = await huntOf(uid, c.req.param("id"));
  const cols = columnsOf(h);
  const col = cols.find((x) => x.id === c.req.param("col") && !x.known && !x.manual);
  if (!col) throw fail(404, "No such column.");
  const b = (await c.req.json().catch(() => ({}))) as { leftOut?: boolean; companyIds?: string[] };
  // "Fill the rest" after "Try 5 first" or "Only new companies": every company may be filled from now on.
  if (col.fillFrom) await saveColumns(h.id, cols.map((x) => (x.id === col.id ? { ...x, fillFrom: null } : x)));
  return c.json(await startFill(uid, h.id, [col.id], true, { leftOut: !!b.leftOut, companyIds: b.companyIds ?? null }));
});

/** Type a value into one cell yourself. It shows as yours and Scout never writes over it; clearing it hands the cell back to Scout. */
app.put("/api/companies/:id/cells/:col", async (c) => {
  const uid = await requireUser(c);
  const co = await one<{ id: string; hunt_id: string; extras: Extra[] | null }>("select id, hunt_id, extras from companies where id = $1 and user_id = $2", [c.req.param("id"), uid]);
  if (!co) throw fail(404, "No such company.");
  const h = await huntOf(uid, co.hunt_id);
  const col = columnsOf(h).find((x) => x.id === c.req.param("col") && !x.known);
  if (!col) throw fail(404, "No such column.");
  const { value } = (await c.req.json()) as { value?: string | null };
  const v = typeof value === "string" ? value.trim().slice(0, 600) : "";
  const rest = (co.extras ?? []).filter((e) => !(e.id === col.id || (!e.id && e.label?.toLowerCase() === col.label.toLowerCase())));
  const cell: Extra | null = v ? { id: col.id, label: col.label, value: col.manual ? v : cleanValue(v, col.type, col.options) ?? v, quote: null, url: null, by: "you" } : null;
  await q("update companies set extras = $2, updated_at = now() where id = $1", [co.id, JSON.stringify(cell ? [...rest, cell] : rest)]);
  return c.json({ cell });
});

/** Which columns are hidden, and the order of your own columns. Hiding keeps every value. */
app.put("/api/hunts/:id/view", async (c) => {
  const uid = await requireUser(c);
  const h = await huntOf(uid, c.req.param("id"));
  const b = (await c.req.json()) as { hidden?: string[]; order?: string[] };
  if (Array.isArray(b.hidden)) await q("update hunts set hidden_cols = $2 where id = $1", [h.id, b.hidden.map(String).filter((k) => /^[a-z_]+(:[\w-]+)?$/.test(k)).slice(0, 60)]);
  if (Array.isArray(b.order)) {
    // The whole table's order (built-in columns too), as column keys.
    await q("update hunts set col_order = $2 where id = $1", [h.id, b.order.map(String).filter((k) => /^[a-z_]+(:[\w-]+)?$/.test(k)).slice(0, 80)]);
    const cols = columnsOf(h);
    const sorted = [...cols].sort((a, z) => (b.order!.indexOf(a.id) + 1 || 999) - (b.order!.indexOf(z.id) + 1 || 999));
    await saveColumns(h.id, sorted);
  }
  return c.json({ ok: true });
});

/** A few column ideas for this hunt, written once by your AI and kept until the columns change. */
app.get("/api/hunts/:id/column-ideas", async (c) => {
  const uid = await requireUser(c);
  const h = await huntOf(uid, c.req.param("id"));
  const cached = (h as unknown as { column_ideas: unknown }).column_ideas;
  if (Array.isArray(cached)) return c.json({ ideas: cached });
  const cols = columnsOf(h);
  const r = await askJson<{ ideas?: { label?: string; question?: string; type?: string; options?: string[] }[] }>(IDEAS_SYSTEM,
    `Who they sell to: ${h.prompt}\nRules: ${h.must_haves.join("; ")}\nExisting columns (never suggest these again, nor anything that asks the same): What they sell, Stage, Raised, HQ, Team size, ${h.must_labels?.join(", ") ?? ""}, ${h.provider?.label ?? "Built with"} (${h.provider?.question ?? "which vendor powers it"}), People, Fit, ${cols.map((x) => `${x.label} (${x.question})`).join(", ")}`);
  const ideas = (Array.isArray(r.ideas) ? r.ideas : []).filter((x) => x?.label && x?.question && !cols.some((y) => y.label.toLowerCase() === String(x.label).toLowerCase()))
    .slice(0, 4).map((x) => { const type = cleanType(x.type); const options = cleanOptions(x.options); return { label: String(x.label).slice(0, 40), question: String(x.question).slice(0, 300), type: (type === "select" || type === "multi_select") && options.length < 2 ? "text" as ColumnType : type, ...(options.length >= 2 ? { options } : {}) }; });
  await q("update hunts set column_ideas = $2 where id = $1", [h.id, JSON.stringify(ideas)]);
  return c.json({ ideas });
});

app.get("/api/runs/latest", async (c) => {
  const uid = await requireUser(c);
  const hunt = c.req.query("hunt");
  const run = await one(`select * from runs where user_id = $1 ${hunt ? "and hunt_id = $2" : ""} order by started_at desc limit 1`, hunt ? [uid, hunt] : [uid]);
  return c.json({ run });
});
app.post("/api/runs/:id/stop", async (c) => { await requireUser(c); stopRun(c.req.param("id")); return c.json({ ok: true }); });

// ---------- companies and people ----------

app.get("/api/companies", async (c) => {
  const uid = await requireUser(c);
  const hunt = c.req.query("hunt");
  // "Also in": the same company in your other hunts, so nobody is emailed twice.
  const rows = (await q(`select co.*, (select count(*) from people p where p.company_id = co.id) people_count,
      (select json_agg(json_build_object('name', trim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')), 'title', p.title) order by p.created_at) from people p where p.company_id = co.id) people,
      (select json_agg(json_build_object('hunt', h2.name, 'huntId', h2.id, 'stage', o.stage, 'status', o.status)) from companies o join hunts h2 on h2.id = o.hunt_id
         where o.domain = co.domain and o.user_id = co.user_id and o.hunt_id <> co.hunt_id and h2.deleted_at is null) also,
      (select json_build_object('status', t.status, 'at', t.last_at, 'threadId', t.id) from threads t where t.company_id = co.id order by t.last_at desc limit 1) thread
    from companies co where co.user_id = $1 ${hunt ? "and co.hunt_id = $2" : ""}
    order by case co.status when 'passed' then 0 when 'unclear' then 1 when 'judging' then 2 when 'reading' then 3 when 'found' then 4 when 'error' then 5 else 6 end, co.fit desc nulls last, co.created_at`, hunt ? [uid, hunt] : [uid])).rows;
  return c.json({ companies: rows.map((r) => ({ ...r, stage_name: stageOf(r.last_round as string | null) })) });
});

app.get("/api/companies/:id", async (c) => {
  const uid = await requireUser(c);
  const co = await one("select * from companies where id = $1 and user_id = $2", [c.req.param("id"), uid]);
  if (!co) throw fail(404, "No such company.");
  const people = (await q(`select p.*, t.id thread_id, t.status thread_status, t.last_at thread_at, t.unread thread_unread from people p
      left join lateral (select id, status, last_at, unread from threads where person_id = p.id order by last_at desc limit 1) t on true where p.company_id = $1 order by p.created_at`, [co.id])).rows;
  const also = (await q(`select h.name hunt, h.id "huntId", o.stage, o.status from companies o join hunts h on h.id = o.hunt_id where o.domain = $1 and o.user_id = $2 and o.hunt_id <> $3 and h.deleted_at is null`, [co.domain, uid, co.hunt_id])).rows;
  (co as Record<string, unknown>).also = also;
  return c.json({ company: { ...co, stage_name: stageOf(co.last_round as string | null) }, people });
});

app.patch("/api/companies/:id", async (c) => {
  const uid = await requireUser(c);
  const b = (await c.req.json()) as { stage?: string; notes?: string | null };
  if (b.stage && !["new", "kept", "contacted", "replied", "meeting", "with_founder", "skipped"].includes(b.stage)) throw fail(400, "Unknown stage.");
  await q("update companies set stage = coalesce($3, stage), notes = case when $4::boolean then $5 else notes end, updated_at = now() where id = $1 and user_id = $2",
    [c.req.param("id"), uid, b.stage ?? null, b.notes !== undefined, typeof b.notes === "string" ? b.notes.slice(0, 4000) : null]);
  return c.json({ ok: true });
});

app.get("/api/people", async (c) => {
  const uid = await requireUser(c);
  const hunt = c.req.query("hunt");
  const rows = (await q(`select p.*, co.name company_name, co.domain company_domain, co.fit company_fit,
      t.id thread_id, t.status thread_status, t.last_at thread_at, t.unread thread_unread
    from people p join companies co on co.id = p.company_id
    left join lateral (select id, status, last_at, unread from threads where person_id = p.id order by last_at desc limit 1) t on true
    where p.user_id = $1 ${hunt ? "and p.hunt_id = $2" : ""} order by co.fit desc nulls last, p.created_at`, hunt ? [uid, hunt] : [uid])).rows;
  return c.json({ people: rows });
});

app.get("/api/calls", async (c) => {
  const uid = await requireUser(c);
  const rows = (await q("select * from calls where user_id = $1 order by at desc limit 200", [uid])).rows;
  return c.json({ calls: rows });
});

chatRoutes(app, requireUser);
dataRoutes(app, requireUser, (c) => c.get("sid") ?? null);
extraRoutes(app, requireUser);
mailRoutes(app, requireUser);
crmRoutes(app, requireUser);
playbookRoutes(app, requireUser);

// ---------- agents and the CLI ----------

app.get("/api/agents", async (c) => { await requireUser(c); return c.json({ agents: agentStatus(), mcpUrl: `http://localhost:${PORT}/mcp` }); });
app.post("/api/agents/:agent/install", async (c) => {
  const uid = await requireUser(c);
  const a = c.req.param("agent") as Agent;
  if (!AGENTS.includes(a)) throw fail(400, "Unknown agent.");
  return c.json(await installAgent(uid, a));
});

/** The CLI's browser sign-in: PKCE, a loopback redirect, and a one-time code. */
app.get("/cli/authorize", async (c) => {
  const challenge = c.req.query("code_challenge") ?? "";
  const redirect = c.req.query("redirect_uri") ?? "";
  const state = c.req.query("state") ?? "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge) || !/^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(redirect) || !/^[A-Za-z0-9_-]{8,128}$/.test(state)) return c.text("This sign-in link is broken. Run scout login again.", 400);
  const uid = await signedIn(c);
  if (!uid) return c.redirect(`${UI_URL}/start?cli=1`, 302);
  const code = newId("code");
  await q("insert into cli_codes (code, user_id, challenge, redirect, expires) values ($1,$2,$3,$4, now() + interval '5 minutes')", [code, uid, challenge, redirect]);
  const u = new URL(redirect); u.searchParams.set("code", code); u.searchParams.set("state", state);
  return c.redirect(u.toString(), 302);
});
app.post("/api/cli/token", async (c) => {
  const { code, code_verifier, name } = (await c.req.json()) as { code?: string; code_verifier?: string; name?: string };
  const row = await one<{ user_id: string; challenge: string; expires: Date }>("delete from cli_codes where code = $1 returning user_id, challenge, expires", [code ?? ""]);
  if (!row || row.expires < new Date() || !code_verifier || !pkceOk(code_verifier, row.challenge)) throw fail(400, "That sign-in did not finish. Run scout login again.");
  return c.json({ token: await mintToken(row.user_id, String(name ?? "Scout CLI").slice(0, 80)) });
});
app.post("/api/cli/logout", async (c) => {
  const t = c.get("bearer");
  if (t) await q("delete from cli_tokens where hash = $1", [sha(t)]);
  return c.json({ ok: true });
});

// ---------- MCP (Streamable HTTP; JSON answers) ----------

app.post("/mcp", async (c) => {
  const uid = await userForToken(c.get("bearer"));
  if (!uid) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Sign in to Scout first: run scout login, or add Scout from its Agents and CLI screen." } }, 401);
  const body = (await c.req.json().catch(() => null)) as Parameters<typeof handleMcp>[1] | Parameters<typeof handleMcp>[1][] | null;
  if (!body || typeof body !== "object") return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  const who = await tokenName(c.get("bearer"));
  if (Array.isArray(body)) return c.json((await Promise.all(body.map((m) => handleMcp(uid, m, who)))).filter(Boolean));
  const r = await handleMcp(uid, body, who);
  return r ? c.json(r) : c.body(null, 202);
});
app.get("/mcp", (c) => c.body(null, 405));

// ---------- the built UI, when it exists (pnpm build; pnpm start) ----------

const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", json: "application/json",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", ico: "image/x-icon",
  woff: "font/woff", woff2: "font/woff2", txt: "text/plain; charset=utf-8", map: "application/json",
};
// resolve() normalises the path: an unresolved ".." would never match file.startsWith(DIST) and every asset would fall through to index.html.
const DIST = resolve(process.env.SCOUT_UI_DIST ?? resolve(ROOT, "ui/dist"));
app.get("*", async (c) => {
  if (c.req.path.startsWith("/api/")) return c.json({ error: { message: "Not found" } }, 404);
  if (!existsSync(DIST)) return c.redirect(`${UI_URL}${c.req.path}`, 302);
  const file = resolve(DIST, `.${c.req.path}`);
  if (file.startsWith(DIST) && existsSync(file) && !file.endsWith("/")) {
    try {
      const type = MIME[file.slice(file.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";
      const cache = c.req.path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
      return new Response(readFileSync(file), { headers: { "content-type": type, "cache-control": cache } });
    } catch { /* directory */ }
  }
  return c.html(readFileSync(resolve(DIST, "index.html"), "utf8"));
});

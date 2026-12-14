// "Your data": where it lives, backups and restore, export and import, hunts from another
// sign-in on this computer, Recently deleted, and picking up runs Scout was closed during.

import { createReadStream, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Context, Hono } from "hono";
import { BACKUP_DIR, backup, insertRows, listBackups, readBackup, restore, saveSettings, settings } from "./backup.js";
import { HOME, VERSION } from "./config.js";
import { one, pool, q } from "./db.js";
import { cellsOf, columnsOf, extraFor, type Column, type Extra } from "./engine/columns.js";
import { cutOffOf, newId, resumeRun, type HuntRow } from "./engine/run.js";
import { othersHere, tidyOwners } from "./owners.js";
import { NPM_PACKAGE } from "./npm.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type App = Hono<any>;
type Need = (c: Context<any>) => Promise<string>;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/** Tables whose rows belong to one person and travel with their hunts. */
const DATA = ["hunts", "runs", "companies", "people", "chats", "trash", "threads", "drafts", "crm_pushes", "playbook"] as const;

function dirSize(dir: string): number {
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const name of readdirSync(dir)) {
    const p = resolve(dir, name);
    try { const st = statSync(p); n += st.isDirectory() ? dirSize(p) : st.size; } catch { /* moved while counting */ }
  }
  return n;
}

/** The latest Scout on npm, checked at most every 6 hours. Nothing about the person is sent. */
let latest: { v: string | null; at: number } = { v: null, at: 0 };
export async function latestVersion(): Promise<string | null> {
  if (Date.now() - latest.at < 6 * 3600_000) return latest.v;
  latest.at = Date.now();
  try {
    const r = await fetch(`https://registry.npmjs.org/${NPM_PACKAGE}/latest`, { signal: AbortSignal.timeout(4000) });
    if (r.ok) latest.v = ((await r.json()) as { version?: string }).version ?? null;
  } catch { /* offline */ }
  return latest.v;
}
const newer = (a: string | null, b: string) => {
  if (!a) return false;
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) { if ((x[i] ?? 0) > (y[i] ?? 0)) return true; if ((x[i] ?? 0) < (y[i] ?? 0)) return false; }
  return false;
};

/** Anything in Recently deleted for more than 30 days goes for good. */
export async function purgeTrash() {
  await q("delete from hunts where deleted_at < now() - interval '30 days'");
  await q("delete from chats where deleted_at < now() - interval '30 days'");
  await q("delete from trash where deleted_at < now() - interval '30 days'");
}

/** Put a deleted column back, with its values. */
async function restoreColumn(uid: string, t: { hunt_id: string; payload: { column: Column; cells: Record<string, Extra> } }) {
  const h = await one<HuntRow>("select * from hunts where id = $1 and user_id = $2", [t.hunt_id, uid]);
  if (!h) throw fail(404, "Its hunt is gone.");
  const cols = columnsOf(h);
  const col = t.payload.column;
  if (cols.some((x) => x.id === col.id)) return;
  await q("update hunts set columns = $2 where id = $1", [h.id, JSON.stringify([...cols, col])]);
  for (const [companyId, cell] of Object.entries(t.payload.cells ?? {})) {
    await q("update companies set extras = coalesce(extras, '[]'::jsonb) || $2::jsonb where id = $1 and hunt_id = $3", [companyId, JSON.stringify([cell]), h.id]);
  }
}

/** Throw a column away: it goes to Recently deleted with every value, for 30 days. */
export async function trashColumn(uid: string, huntId: string, col: Column) {
  const cells = await cellsOf(huntId, col);
  await q("insert into trash (id, user_id, kind, hunt_id, label, payload) values ($1,$2,'column',$3,$4,$5)", [newId("trash"), uid, huntId, col.label, JSON.stringify({ column: col, cells })]);
}

/** CSV with a header row; every value quoted so commas and line breaks are safe in Sheets. */
const csv = (rows: (string | number | null | undefined)[][]) => rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");

export function dataRoutes(app: App, requireUser: Need, sidOf: (c: Context<any>) => string | null) {
  app.get("/api/data", async (c) => {
    const uid = await requireUser(c);
    const n = (await one<Record<string, string>>(`select (select count(*) from hunts where user_id = $1 and deleted_at is null) hunts, (select count(*) from companies where user_id = $1) companies,
      (select count(*) from people where user_id = $1) people, (select count(*) from chats where user_id = $1 and deleted_at is null) chats, (select count(*) from threads where user_id = $1) threads`, [uid]))!;
    const trash = [
      ...(await q<{ id: string; label: string; kind: string; hunt: string | null; deleted_at: Date }>("select t.id, t.label, t.kind, h.name hunt, t.deleted_at from trash t left join hunts h on h.id = t.hunt_id where t.user_id = $1", [uid])).rows,
      ...(await q<{ id: string; label: string; kind: string; hunt: null; deleted_at: Date }>("select id, name label, 'hunt' kind, null hunt, deleted_at from hunts where user_id = $1 and deleted_at is not null", [uid])).rows,
      ...(await q<{ id: string; label: string; kind: string; hunt: string; deleted_at: Date }>("select ch.id, ch.title label, 'chat' kind, h.name hunt, ch.deleted_at from chats ch join hunts h on h.id = ch.hunt_id where ch.user_id = $1 and ch.deleted_at is not null", [uid])).rows,
    ].sort((a, z) => z.deleted_at.getTime() - a.deleted_at.getTime());
    const lv = await latestVersion();
    return c.json({
      home: HOME, bytes: dirSize(resolve(HOME, "db")),
      counts: Object.fromEntries(Object.entries(n).map(([k, v]) => [k, Number(v)])),
      backups: listBackups().map((b) => ({ name: b.name, kind: b.kind, at: b.at, bytes: b.bytes })),
      backupDir: settings().backupDir ?? null, others: await othersHere(uid), trash,
      version: VERSION, latest: lv, update: newer(lv, VERSION),
    });
  });

  app.get("/api/version", async (c) => { const lv = await latestVersion(); return c.json({ version: VERSION, latest: lv, update: newer(lv, VERSION) }); });

  app.post("/api/data/backup", async (c) => {
    await requireUser(c);
    const b = await backup(pool, "manual");
    return c.json({ name: b.name, bytes: b.bytes });
  });

  app.put("/api/data/settings", async (c) => {
    await requireUser(c);
    const b = (await c.req.json()) as { backupDir?: string | null };
    let dir = typeof b.backupDir === "string" ? b.backupDir.trim().replace(/^~(?=\/|$)/, process.env.HOME ?? "~") : null;
    if (dir) {
      try { mkdirSync(dir, { recursive: true }); writeFileSync(resolve(dir, ".scout-write-test"), "ok"); } catch (e) { throw fail(400, `Scout can't write to that folder: ${(e as Error).message.slice(0, 120)}`); }
    } else dir = null;
    saveSettings({ backupDir: dir });
    if (dir) await backup(pool, "manual");
    return c.json({ backupDir: dir });
  });

  /** Replace everything here with a backup. A backup of now is taken first, so this can be undone. */
  app.post("/api/data/restore", async (c) => {
    const uid = await requireUser(c);
    const me = await one<{ one_user_id: string | null }>("select one_user_id from users where id = $1", [uid]);
    const { name } = (await c.req.json()) as { name?: string };
    const b = listBackups().find((x) => x.name === name);
    if (!b) throw fail(404, "No such backup.");
    const counts = await restore(pool, b.file);
    await tidyOwners(() => {});
    // Keep this browser signed in as the same One account after the swap.
    const sid = sidOf(c);
    const back = me?.one_user_id ? await one<{ id: string }>("select id from users where one_user_id = $1", [me.one_user_id]) : await one<{ id: string }>("select id from users where id = $1", [uid]);
    if (sid && back) await q("insert into sessions (sid, user_id) values ($1,$2) on conflict (sid) do update set user_id = excluded.user_id", [sid, back.id]);
    return c.json({ ok: true, counts });
  });

  /** Everything, as one Scout backup file (opens again with Import or Restore). */
  app.get("/api/data/export", async (c) => {
    await requireUser(c);
    const b = await backup(pool, "manual");
    return new Response(createReadStream(b.file) as unknown as ReadableStream, { headers: { "content-type": "application/gzip", "content-disposition": `attachment; filename="${b.name}"` } });
  });

  /** A hunt as CSV for Sheets: its companies (with your columns) or its people. `ids` narrows it to a selection. */
  app.get("/api/hunts/:id/export.csv", async (c) => {
    const uid = await requireUser(c);
    const h = await one<HuntRow>("select * from hunts where id = $1 and user_id = $2", [c.req.param("id"), uid]);
    if (!h) throw fail(404, "No such hunt.");
    const what = c.req.query("what") === "people" ? "people" : "companies";
    const ids = (c.req.query("ids") ?? "").split(",").filter(Boolean);
    const slug = h.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    let body: string;
    if (what === "people") {
      const rows = (await q<Record<string, any>>(`select p.*, co.name company, co.domain from people p join companies co on co.id = p.company_id where p.hunt_id = $1 ${ids.length ? "and (p.id = any($2) or p.company_id = any($2))" : ""} order by co.fit desc nulls last, p.created_at`, ids.length ? [h.id, ids] : [h.id])).rows;
      body = csv([["First name", "Last name", "Title", "Company", "Domain", "Email", "Email check", "Phone", "LinkedIn", "Seniority", "Department"],
        ...rows.map((p) => [p.first_name, p.last_name, p.title, p.company, p.domain, p.email, p.check_status, p.phone, p.linkedin, p.seniority, p.department])]);
    } else {
      const cols = columnsOf(h);
      const rows = (await q<Record<string, any>>(`select co.*, (select string_agg(trim(coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'')) || coalesce(' <' || p.email || '>', ''), '; ') from people p where p.company_id = co.id) people
        from companies co where co.hunt_id = $1 ${ids.length ? "and co.id = any($2)" : ""} order by case co.status when 'passed' then 0 when 'unclear' then 1 else 2 end, co.fit desc nulls last`, ids.length ? [h.id, ids] : [h.id])).rows;
      body = csv([["Company", "Domain", "Website", "LinkedIn", "Status", "Fit", "What they sell", "HQ city", "HQ country", "Team size", "Founded", "Raised (USD)", "Last round", ...h.must_haves.map((m, i) => h.must_labels?.[i] || m), h.provider?.label ?? "Built with", ...cols.map((x) => x.label), "People", "Why them", "Pipeline", "Notes"],
        ...rows.map((co) => [co.name, co.domain, co.url, co.linkedin, co.competitor ? "competitor" : co.status, co.fit, co.sells, co.city, co.country, co.headcount, co.founded, co.funding_total, co.last_round,
          ...h.must_haves.map((m, i) => { const r = (co.rules ?? []).find((x: any) => x.rule === m) ?? (co.rules ?? [])[i]; return r ? (r.verdict === "pass" ? "Yes" : r.verdict === "fail" ? "No" : "Unclear") : ""; }),
          co.built_with, ...cols.map((x) => x.known ? co[x.known] : extraFor(co.extras, x)?.value ?? ""), co.people, co.status === "left_out" ? co.left_out_reason : co.why, co.stage, co.notes])]);
    }
    return new Response("﻿" + body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${slug}-${what}.csv"` } });
  });

  /**
   * Import a Scout file (an export or a backup): its hunts are added next to yours with new ids.
   * Nothing of yours is replaced.
   */
  app.post("/api/data/import", async (c) => {
    const uid = await requireUser(c);
    const buf = Buffer.from(await c.req.arrayBuffer());
    if (!buf.length) throw fail(400, "Choose a Scout file to import.");
    mkdirSync(BACKUP_DIR, { recursive: true });
    const file = resolve(BACKUP_DIR, `import-${Date.now()}.jsonl.gz.part`);
    writeFileSync(file, buf);
    const keep = new Set(["hunts", "runs", "companies", "people", "pages", "chats", "chat_messages"]);
    const rows: Record<string, Record<string, unknown>[]> = {};
    try {
      for await (const l of readBackup(file)) if (l.t && l.r && keep.has(l.t)) (rows[l.t] ??= []).push(l.r);
    } catch (e) { throw fail(400, `That isn't a Scout file: ${(e as Error).message.slice(0, 100)}`); }
    finally { try { (await import("node:fs")).rmSync(file, { force: true }); } catch { /* best effort */ } }
    const map = new Map<string, string>();
    const remap = (id: unknown, prefix: string) => { const k = String(id); if (!map.has(k)) map.set(k, newId(prefix)); return map.get(k)!; };
    const ref = (id: unknown) => (id == null ? null : map.get(String(id)) ?? null);
    const hunts = (rows.hunts ?? []).filter((h) => !h.deleted_at);
    if (!hunts.length) throw fail(400, "That file has no hunts in it.");
    const huntIds = new Set(hunts.map((h) => String(h.id)));
    const client = await pool.connect();
    const cols = async (t: string) => new Set((await client.query<{ c: string }>("select column_name c from information_schema.columns where table_schema = 'public' and table_name = $1", [t])).rows.map((r) => r.c));
    try {
      await client.query("begin");
      const mine = new Set((await client.query<{ name: string }>("select name from hunts where user_id = $1", [uid])).rows.map((r) => r.name));
      await insertRows(client, "hunts", hunts.map((h) => ({ ...h, id: remap(h.id, "hunt"), user_id: uid, name: mine.has(String(h.name)) ? `${h.name} (imported)` : h.name })), await cols("hunts"));
      const runs = (rows.runs ?? []).filter((r) => huntIds.has(String(r.hunt_id)));
      await insertRows(client, "runs", runs.map((r) => ({ ...r, id: remap(r.id, "run"), hunt_id: ref(r.hunt_id), user_id: uid, status: r.status === "running" ? "stopped" : r.status, cut_off: false })), await cols("runs"));
      const cos = (rows.companies ?? []).filter((r) => huntIds.has(String(r.hunt_id)));
      await insertRows(client, "companies", cos.map((r) => ({ ...r, id: remap(r.id, "co"), hunt_id: ref(r.hunt_id), run_id: ref(r.run_id), user_id: uid, crm: {} })), await cols("companies"));
      const ppl = (rows.people ?? []).filter((r) => huntIds.has(String(r.hunt_id)) && map.has(String(r.company_id)));
      await insertRows(client, "people", ppl.map((r) => ({ ...r, id: remap(r.id, "per"), company_id: ref(r.company_id), hunt_id: ref(r.hunt_id), user_id: uid, crm: {} })), await cols("people"));
      await insertRows(client, "pages", rows.pages ?? [], await cols("pages"), "on conflict (url) do nothing");
      const chats = (rows.chats ?? []).filter((r) => huntIds.has(String(r.hunt_id)) && !r.deleted_at);
      await insertRows(client, "chats", chats.map((r) => ({ ...r, id: remap(r.id, "chat"), hunt_id: ref(r.hunt_id), user_id: uid })), await cols("chats"));
      const msgs = (rows.chat_messages ?? []).filter((r) => map.has(String(r.chat_id)));
      await insertRows(client, "chat_messages", msgs.map((r) => ({ ...r, id: remap(r.id, "msg"), chat_id: ref(r.chat_id) })), await cols("chat_messages"));
      await client.query("commit");
      return c.json({ hunts: hunts.length, companies: cos.length, people: ppl.length, chats: chats.length });
    } catch (e) {
      await client.query("rollback").catch(() => {});
      throw e;
    } finally { client.release(); }
  });

  /** Bring the hunts made under another sign-in on this computer to this one. */
  app.post("/api/data/claim", async (c) => {
    const uid = await requireUser(c);
    const { userId } = (await c.req.json()) as { userId?: string };
    if (!userId || userId === uid || !(await othersHere(uid)).some((o) => o.id === userId)) throw fail(404, "Nothing to bring here.");
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("delete from playbook a using playbook b where a.user_id = $1 and b.user_id = $2 and a.kind = 'competitor' and b.kind = 'competitor' and a.domain = b.domain", [userId, uid]);
      for (const t of DATA) await client.query(`update ${t} set user_id = $2 where user_id = $1`, [userId, uid]);
      await client.query("update calls set user_id = $2 where user_id = $1", [userId, uid]);
      await client.query("commit");
    } catch (e) { await client.query("rollback").catch(() => {}); throw e; } finally { client.release(); }
    return c.json({ ok: true });
  });

  app.post("/api/trash/:id/restore", async (c) => {
    const uid = await requireUser(c);
    const id = c.req.param("id");
    if (await one("update hunts set deleted_at = null where id = $1 and user_id = $2 and deleted_at is not null returning id", [id, uid])) return c.json({ ok: true, kind: "hunt" });
    if (await one("update chats set deleted_at = null where id = $1 and user_id = $2 and deleted_at is not null returning id", [id, uid])) return c.json({ ok: true, kind: "chat" });
    const t = await one<{ id: string; kind: string; hunt_id: string; payload: any }>("select * from trash where id = $1 and user_id = $2", [id, uid]);
    if (!t) throw fail(404, "It's no longer in Recently deleted.");
    if (t.kind === "column") await restoreColumn(uid, t);
    await q("delete from trash where id = $1", [t.id]);
    return c.json({ ok: true, kind: t.kind });
  });

  app.get("/api/runs/cutoff", async (c) => {
    await requireUser(c);
    const hunt = c.req.query("hunt");
    return c.json({ cutoff: hunt ? await cutOffOf(hunt) : null });
  });
  app.post("/api/runs/:id/resume", async (c) => {
    const uid = await requireUser(c);
    const runId = await resumeRun(uid, c.req.param("id"));
    return c.json({ runId });
  });
  app.post("/api/runs/:id/dismiss", async (c) => {
    const uid = await requireUser(c);
    await q("update runs set cut_off = false where id = $1 and user_id = $2", [c.req.param("id"), uid]);
    return c.json({ ok: true });
  });
}

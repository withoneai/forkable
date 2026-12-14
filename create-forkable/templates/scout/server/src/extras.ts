// The things a growth team asks for in week one: change or copy a hunt, saved views, search
// everything (⌘K), add one company by its website, what a run will cost, and what a hunt spent.

import type { Context, Hono } from "hono";
import { one, q } from "./db.js";
import { columnsOf } from "./engine/columns.js";
import { domainOf } from "./engine/apps.js";
import { newId, startReadRun, type HuntRow } from "./engine/run.js";
import { titleOf } from "./one.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type App = Hono<any>;
type Need = (c: Context<any>) => Promise<string>;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const arr = (v: unknown) => (Array.isArray(v) ? v.map(String).map((s) => s.trim()).filter(Boolean) : null);

async function huntOf(uid: string, id: string): Promise<HuntRow & { views: unknown[]; angle: string | null }> {
  const h = await one<HuntRow & { views: unknown[]; angle: string | null }>("select * from hunts where id = $1 and user_id = $2 and deleted_at is null", [id, uid]);
  if (!h) throw fail(404, "No such hunt.");
  return h;
}

export interface SavedView { id: string; name: string; tab: string; sort: string; filters: Record<string, unknown>; hidden?: string[] }

export function extraRoutes(app: App, requireUser: Need) {
  /**
   * Rename a hunt or change what it looks for. New rules apply to companies found from now on;
   * the companies already judged keep their verdicts (the panel says so).
   */
  app.patch("/api/hunts/:id", async (c) => {
    const uid = await requireUser(c);
    const h = await huntOf(uid, c.req.param("id"));
    const b = (await c.req.json()) as Record<string, unknown>;
    const name = typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 60) : h.name;
    const prompt = typeof b.prompt === "string" && b.prompt.trim() ? b.prompt.trim().slice(0, 2000) : h.prompt;
    const must = arr(b.mustHaves)?.slice(0, 6) ?? h.must_haves;
    const labels = arr(b.mustLabels) ?? h.must_labels ?? [];
    const changedSearch = prompt !== h.prompt || JSON.stringify(must) !== JSON.stringify(h.must_haves) || JSON.stringify(arr(b.countries) ?? h.countries) !== JSON.stringify(h.countries) || JSON.stringify(arr(b.stages) ?? h.stages) !== JSON.stringify(h.stages);
    await q(`update hunts set name = $2, prompt = $3, must_haves = $4, must_labels = $5, nice_to_haves = $6, titles = $7, countries = $8, stages = $9,
             employees_min = $10, employees_max = $11, max_companies = $12, angle = $13, queries = case when $14 then '{}' else queries end where id = $1`,
      [h.id, name, prompt, must, must.map((m, i) => labels[i] || m.split(/\s+/).slice(0, 3).join(" ")), arr(b.niceToHaves) ?? h.nice_to_haves, arr(b.titles) ?? h.titles,
       arr(b.countries) ?? h.countries, arr(b.stages) ?? h.stages,
       b.employeesMin === undefined ? h.employees_min : (b.employeesMin as number | null), b.employeesMax === undefined ? h.employees_max : (b.employeesMax as number | null),
       typeof b.maxCompanies === "number" ? Math.max(5, Math.min(100, Math.round(b.maxCompanies))) : h.max_companies,
       typeof b.angle === "string" ? b.angle.trim().slice(0, 600) || null : h.angle, changedSearch]);
    return c.json({ ok: true, searchChanged: changedSearch });
  });

  /** A copy of a hunt's search, rules and columns, with no companies yet ("Same hunt, but for Europe"). */
  app.post("/api/hunts/:id/duplicate", async (c) => {
    const uid = await requireUser(c);
    const h = await huntOf(uid, c.req.param("id"));
    const b = (await c.req.json().catch(() => ({}))) as { name?: string };
    const id = newId("hunt");
    const cols = columnsOf(h).map(({ fillFrom: _f, ...rest }) => rest);
    await q(`insert into hunts (id, user_id, name, prompt, countries, stages, employees_min, employees_max, must_haves, nice_to_haves, titles, leave_out, queries, max_companies,
             must_labels, provider, extract, page_hints, columns, hidden_cols, angle, views)
             select $3, user_id, $4, prompt, countries, stages, employees_min, employees_max, must_haves, nice_to_haves, titles, leave_out, '{}', max_companies,
             must_labels, provider, extract, page_hints, $5, hidden_cols, angle, views from hunts where id = $1 and user_id = $2`,
      [h.id, uid, id, (b.name?.trim() || `${h.name} copy`).slice(0, 60), JSON.stringify(cols)]);
    return c.json({ id });
  });

  /** Saved views: a tab, filters, sort and hidden columns under a name ("Twenty's view picker"). */
  app.put("/api/hunts/:id/views", async (c) => {
    const uid = await requireUser(c);
    const h = await huntOf(uid, c.req.param("id"));
    const { views } = (await c.req.json()) as { views?: SavedView[] };
    const clean = (Array.isArray(views) ? views : []).slice(0, 20).map((v) => ({
      id: String(v.id || newId("view")).slice(0, 40), name: String(v.name ?? "View").trim().slice(0, 40) || "View",
      tab: String(v.tab ?? "passed"), sort: String(v.sort ?? "fit"), filters: v.filters && typeof v.filters === "object" ? v.filters : {}, hidden: Array.isArray(v.hidden) ? v.hidden.map(String).slice(0, 60) : undefined,
    }));
    await q("update hunts set views = $2 where id = $1", [h.id, JSON.stringify(clean)]);
    return c.json({ views: clean });
  });

  /** ⌘K: hunts, companies, people and chats that match, a few of each. */
  app.get("/api/search", async (c) => {
    const uid = await requireUser(c);
    const words = (c.req.query("q") ?? "").toLowerCase().match(/[\p{L}\p{N}@._-]{2,}/gu)?.slice(0, 5) ?? [];
    if (!words.length) return c.json({ hunts: [], companies: [], people: [], chats: [] });
    const like = (expr: string, start: number) => words.map((_, i) => `lower(${expr}) like $${start + i}`).join(" and ");
    const params = [uid, ...words.map((w) => `%${w}%`)];
    const [hunts, companies, people, chats] = await Promise.all([
      q(`select id, name, prompt from hunts where user_id = $1 and deleted_at is null and ${like("name || ' ' || prompt", 2)} order by created_at desc limit 5`, params),
      q(`select co.id, co.name, co.domain, co.status, co.hunt_id, h.name hunt from companies co join hunts h on h.id = co.hunt_id
         where co.user_id = $1 and h.deleted_at is null and ${like("co.name || ' ' || co.domain || ' ' || coalesce(co.sells,'') || ' ' || coalesce(co.notes,'')", 2)}
         order by case co.status when 'passed' then 0 when 'unclear' then 1 else 2 end, co.fit desc nulls last limit 8`, params),
      q(`select p.id, p.first_name, p.last_name, p.title, p.email, p.company_id, p.hunt_id, co.name company, co.domain from people p join companies co on co.id = p.company_id join hunts h on h.id = p.hunt_id
         where p.user_id = $1 and h.deleted_at is null and ${like("coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'') || ' ' || coalesce(p.title,'') || ' ' || coalesce(p.email,'') || ' ' || co.name", 2)} limit 6`, params),
      q(`select ch.id, ch.title, ch.hunt_id, h.name hunt from chats ch join hunts h on h.id = ch.hunt_id where ch.user_id = $1 and ch.deleted_at is null and h.deleted_at is null
         and (${like("ch.title", 2)} or exists (select 1 from chat_messages m where m.chat_id = ch.id and ${like("m.content", 2)})) order by ch.updated_at desc limit 5`, params),
    ]);
    return c.json({ hunts: hunts.rows, companies: companies.rows, people: people.rows, chats: chats.rows });
  });

  /** "I know someone there": add a person by hand. Their email is yours to vouch for, so it is not checked. */
  app.post("/api/companies/:id/people", async (c) => {
    const uid = await requireUser(c);
    const co = await one<{ id: string; hunt_id: string }>("select id, hunt_id from companies where id = $1 and user_id = $2", [c.req.param("id"), uid]);
    if (!co) throw fail(404, "No such company.");
    const b = (await c.req.json()) as { first_name?: string; last_name?: string; title?: string; email?: string };
    const email = String(b.email ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail(400, "Type a full email address.");
    const first = String(b.first_name ?? "").trim().slice(0, 60) || null;
    if (!first) throw fail(400, "Type their first name.");
    const id = newId("per");
    const r = await q(`insert into people (id, company_id, hunt_id, user_id, first_name, last_name, title, email, email_source, check_status, check_source, check_detail)
      values ($1,$2,$3,$4,$5,$6,$7,$8,'you','unchecked','you','Added by you') on conflict (company_id, email) do nothing`,
      [id, co.id, co.hunt_id, uid, first, String(b.last_name ?? "").trim().slice(0, 60) || null, String(b.title ?? "").trim().slice(0, 120) || null, email]);
    if (!r.rowCount) throw fail(409, `${email} is already here.`);
    return c.json({ person: await one("select * from people where id = $1", [id]) });
  });

    /** "I know a company. Add it": paste a website and Scout reads and judges only that one. */
  app.post("/api/hunts/:id/companies", async (c) => {
    const uid = await requireUser(c);
    const h = await huntOf(uid, c.req.param("id"));
    const { url } = (await c.req.json()) as { url?: string };
    const raw = (url ?? "").trim();
    const full = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const domain = domainOf(full);
    if (!domain || !/\.[a-z]{2,}$/i.test(domain)) throw fail(400, "Paste a company's website, like acme.com.");
    const have = await one<{ id: string; status: string }>("select id, status from companies where hunt_id = $1 and domain = $2", [h.id, domain]);
    if (have && !["left_out", "error"].includes(have.status)) throw fail(400, `${domain} is already in this hunt.`);
    const running = await one("select 1 from runs where hunt_id = $1 and status = 'running'", [h.id]);
    if (running) throw fail(400, "Wait for the current run to finish, then add it.");
    const id = have?.id ?? newId("co");
    const name = domain.split(".")[0]!.replace(/^./, (x) => x.toUpperCase());
    if (!have) await q("insert into companies (id, hunt_id, user_id, domain, name, url, status) values ($1,$2,$3,$4,$5,$6,'found')", [id, h.id, uid, domain, name, `https://${domain}`]);
    const runId = await startReadRun(uid, h.id, [id]);
    return c.json({ id, runId });
  });

  /**
   * What "Find more" will cost, before it runs, and what this hunt has spent so far (from the
   * Activity log). Estimates follow how a run works: a search per query, about two pages read per
   * company, and one AI call to judge each company.
   */
  app.get("/api/hunts/:id/cost", async (c) => {
    const uid = await requireUser(c);
    const h = await huntOf(uid, c.req.param("id"));
    const n = Math.max(5, Math.min(100, Number(c.req.query("size")) || h.max_companies));
    const queries = h.queries.length || 5;
    const spent = (await q<{ platform: string; n: string }>(`select platform, count(*) n from calls where user_id = $1 and run_id in (select id from runs where hunt_id = $2) group by platform order by count(*) desc`, [uid, h.id])).rows;
    return c.json({
      estimate: { companies: n, searches: queries, reads: Math.round(n * 2.4), ai: n + (h.queries.length ? 0 : 1) },
      spent: spent.map((s) => ({ platform: s.platform, title: titleOf(s.platform), calls: Number(s.n) })),
    });
  });
}

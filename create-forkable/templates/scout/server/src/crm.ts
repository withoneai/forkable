// Push to HubSpot or Attio. Scout's research is the source; the CRM is the destination.
//
//   never twice   HubSpot: people match on email (batch upsert); companies are searched by domain
//                 first, because domain is not a unique property in HubSpot by default.
//                 Attio: "Assert a Record" matches people on email_addresses, companies on domains.
//   linked        every person is linked to their company; one list per hunt holds the batch.
//   yours wins    on a record that already exists, Scout fills only empty fields unless you
//                 chose to overwrite. Lifecycle stage and lead status are set only on new records.
//   evidence      fit, why them and every quote (with its page) go in as a note, once per company.
//
// Field names are read from your CRM first, so Scout writes only to fields that exist; the
// "Scout:" fields are created only when you tick the box.

import type { Context, Hono } from "hono";
import { one, q } from "./db.js";
import { columnsOf, extraFor, type Column, type Extra } from "./engine/columns.js";
import { stageOf, type HuntRow } from "./engine/run.js";
import { call, connections, type CallResult, type Connection } from "./one.js";
import { newId } from "./engine/run.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type App = Hono<any>;
type Need = (c: Context<any>) => Promise<string>;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
export type CrmPlatform = "hubspot" | "attio";

const A = {
  hubspot: {
    props: { id: "conn_mod_def::GOllhf7KbKA::6V4_tSkPT1e4kxpZmmlexw", method: "GET", path: "/crm/properties/2026-09/{{objectType}}" },
    createProp: { id: "conn_mod_def::GOllhVNDdZg::BMGcwuxGTNmLxPW3Adho1A", method: "POST", path: "/crm/properties/2026-09/{{objectType}}" },
    searchCompanies: { id: "conn_mod_def::GOllVSs6Ikg::M26mszLHSRKYjzG98QOFNw", method: "POST", path: "/crm/objects/2026-09/companies/search" },
    createCompany: { id: "conn_mod_def::GOllU9BAb2A::NxuM1wjBRZ-ZecTe5GRJgQ", method: "POST", path: "/crm/objects/2026-09/companies" },
    updateCompany: { id: "conn_mod_def::GOllVTNgvig::qhVgQnoaSFCkNpdTPb_WnA", method: "PATCH", path: "/crm/objects/2026-09/companies/{{companyId}}" },
    searchContacts: { id: "conn_mod_def::GOllV7shFWg::9x4Av8doRsqtwif-m7czeQ", method: "POST", path: "/crm/objects/2026-09/contacts/search" },
    upsertContacts: { id: "conn_mod_def::GOllVjiK7Xg::039vRFkISQCFleCj5Z1qqA", method: "POST", path: "/crm/objects/2026-09/contacts/batch/upsert" },
    associate: { id: "conn_mod_def::GOllR_WfTrg::7ggkmsiNSHenc3kax65nbA", method: "PUT", path: "/crm/objects/2026-09/{{fromObjectType}}/{{fromObjectId}}/associations/default/{{toObjectType}}/{{toObjectId}}" },
    note: { id: "conn_mod_def::GOlldH-Gg7g::TFub4qs1Sa-8Z7HGS4Nylw", method: "POST", path: "/crm/objects/2026-09/notes" },
    createList: { id: "conn_mod_def::GOllbpo98WA::xk96wGRTQ9aagpWRc3Rlxg", method: "POST", path: "/crm/lists/2026-09" },
    addToList: { id: "conn_mod_def::GOllbesDHgA::FaXyKFI4SmKyBBCu0Q_5-Q", method: "PUT", path: "/crm/lists/2026-09/{{listId}}/memberships/add" },
    account: { id: "conn_mod_def::GJ3jRLECRkM::lBDjqllWStu_7SjZb1LvSg", method: "GET", path: "/account-info/v3/details" },
  },
  attio: {
    attributes: { id: "conn_mod_def::GJ0CUu2JX64::UwvrQXVcRTeJ00QHKWVKbQ", method: "GET", path: "/{{target}}/{{identifier}}/attributes" },
    createAttribute: { id: "conn_mod_def::GJ0CUfIvM9I::Jo3yMY0wS7GW6L1U0e-ffA", method: "POST", path: "/{{target}}/{{identifier}}/attributes" },
    assert: { id: "conn_mod_def::GJ0CaZyhaFQ::Kzy79dY6TWW-84Z-BA-awA", method: "PUT", path: "/objects/{{object}}/records" },
    createList: { id: "conn_mod_def::GJ0CYYiDmhs::gNYcxXMSQq6ius8TNcNHSw", method: "POST", path: "/lists" },
    entry: { id: "conn_mod_def::GJ0CWYp73sk::4ZNSUZzSTna0s-NVYaeMfw", method: "PUT", path: "/lists/{{list}}/entries" },
    note: { id: "conn_mod_def::GJ0CZWRtEuU::n-NZ0VSqT3ym9zT9fBrefQ", method: "POST", path: "/notes" },
  },
} as const;
type Act = { id: string; method: string; path: string };

interface CoRow {
  id: string; hunt_id: string; name: string; domain: string; url: string; sells: string | null; description: string | null; headcount: number | null; founded: number | null;
  city: string | null; country: string | null; funding_total: string | null; last_round: string | null; status: string; fit: number | null; why: string | null; stage: string;
  rules: { rule: string; verdict: string; quote: string | null; url: string | null }[]; extras: Extra[] | null; built_with: string | null; built_with_quote: string | null; built_with_url: string | null; notes: string | null; crm: Record<string, any>;
}
interface PersonRow { id: string; company_id: string; first_name: string | null; last_name: string | null; title: string | null; email: string | null; linkedin: string | null; check_status: string; check_source: string | null; crm: Record<string, any> }
export interface PushOpts { list: boolean; createFields: boolean; overwrite: boolean }
export interface PushResult { platform: CrmPlatform; companies: { created: number; updated: number }; people: { created: number; updated: number }; listUrl: string | null; listName: string | null; errors: string[]; links: { companyId: string; url: string | null }[] }

const LANE: Record<string, string> = { new: "New", kept: "Kept", contacted: "Contacted", replied: "Replied", meeting: "Meeting", with_founder: "With a founder", skipped: "Skipped" };
const empty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && !v.length);
const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);

async function crmConn(userId: string, platform: CrmPlatform): Promise<Connection> {
  const c = (await connections(userId).catch(() => [] as Connection[])).find((x) => x.platform === platform);
  if (!c) throw fail(400, `Connect ${platform === "hubspot" ? "HubSpot" : "Attio"} in One first (Your apps, at the bottom left), with write access.`);
  return c;
}
async function run(userId: string, conn: Connection, act: Act, label: string, o: { body?: unknown; query?: Record<string, string>; pathParams?: Record<string, string | number> } = {}): Promise<CallResult> {
  return call(userId, null, conn, { platform: conn.platform, actionId: act.id, method: act.method, path: act.path, label, ...o });
}
const errOf = (r: CallResult) => r.blocked ? "Your connection doesn't allow writing. Give Scout read and write access in One." : (r.error ?? `answered ${r.status}`);

/** The evidence, as one plain-text note. */
function noteText(co: CoRow, h: HuntRow, cols: Column[]): string {
  const lines = [`Scout research · hunt "${h.name}"`, co.fit != null ? `Fit: ${co.fit}/100` : null, co.why ? `Why them: ${co.why}` : null, ""];
  for (const r of co.rules ?? []) lines.push(`${r.verdict === "pass" ? "✓" : r.verdict === "fail" ? "✗" : "?"} ${r.rule}${r.quote ? `\n   "${r.quote}"${r.url ? ` (${r.url})` : ""}` : ""}`);
  if (co.built_with && co.built_with !== "Not seen") lines.push(`${h.provider?.label ?? "Built with"}: ${co.built_with}${co.built_with_quote ? ` · "${co.built_with_quote}"` : ""}${co.built_with_url ? ` (${co.built_with_url})` : ""}`);
  for (const c of cols) { const e = extraFor(co.extras, c); if (e?.value) lines.push(`${c.label}: ${e.value}${e.quote ? ` · "${e.quote}"` : ""}${e.url ? ` (${e.url})` : ""}`); }
  if (co.notes) lines.push("", `Notes: ${co.notes}`);
  return lines.filter((l) => l !== null).join("\n").slice(0, 60000);
}
const valueOf = (co: CoRow, c: Column) => (c.known ? (co as any)[c.known] : extraFor(co.extras, c)?.value) ?? null;

/** Your CRM's own fields, read once a day (or when Scout just created some). */
async function fieldsOf(userId: string, conn: Connection, platform: CrmPlatform, object: string, fresh = false): Promise<any[]> {
  if (!fresh) {
    const c = await one<{ fields: any[] }>("select fields from crm_fields where user_id = $1 and platform = $2 and object = $3 and fetched_at > now() - interval '1 day'", [userId, platform, object]);
    if (c) return c.fields;
  }
  const r = platform === "hubspot"
    ? await run(userId, conn, A.hubspot.props, `HubSpot · Read ${object} fields`, { pathParams: { objectType: object } })
    : await run(userId, conn, A.attio.attributes, `Attio · Read ${object} fields`, { pathParams: { target: object.startsWith("list:") ? "lists" : "objects", identifier: object.replace(/^list:/, "") } });
  if (!r.ok) throw fail(502, `${platform === "hubspot" ? "HubSpot" : "Attio"} didn't share its fields: ${errOf(r)}`);
  const fields = ((r.data as any)?.results ?? (r.data as any)?.data ?? []) as any[];
  await q("insert into crm_fields (user_id, platform, object, fields) values ($1,$2,$3,$4) on conflict (user_id, platform, object) do update set fields = excluded.fields, fetched_at = now()", [userId, platform, object, JSON.stringify(fields)]);
  return fields;
}

// ---------------- what goes where (also shown in the push dialog) ----------------

/** HubSpot property for each Scout company field; the push sends only those your portal has. */
function hubspotCompanyProps(co: CoRow, h: HuntRow, cols: Column[], isNew: boolean): Record<string, string> {
  const p: Record<string, string | number | null | undefined> = {
    name: co.name, domain: co.domain, website: co.url, description: co.sells ?? co.description, numberofemployees: co.headcount, founded_year: co.founded,
    city: co.city, country: co.country, total_money_raised: co.funding_total ? String(Math.round(Number(co.funding_total))) : null,
    scout_fit: co.fit, scout_last_round: stageOf(co.last_round) ?? co.last_round, scout_hunt: h.name, scout_review: LANE[co.stage] ?? co.stage,
    ...(isNew ? { lifecyclestage: "lead" } : {}),
  };
  for (const c of cols) if (!c.known) p[`scout_${slugOf(c.label)}`] = valueOf(co, c);
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)]));
}
function hubspotContactProps(p: PersonRow, co: CoRow, isNew: boolean): Record<string, string> {
  const x: Record<string, string | null> = { email: p.email, firstname: p.first_name, lastname: p.last_name, jobtitle: p.title, company: co.name, website: co.url,
    hs_linkedin_url: p.linkedin, ...(isNew ? { lifecyclestage: "lead", hs_lead_status: "NEW" } : {}) };
  return Object.fromEntries(Object.entries(x).filter(([, v]) => v != null && v !== "")) as Record<string, string>;
}
/** The "Scout:" fields Scout can create, with their HubSpot types. */
function scoutHubspotFields(cols: Column[]) {
  return [
    { name: "scout_fit", label: "Scout: Fit", type: "number", fieldType: "number" },
    { name: "scout_last_round", label: "Scout: Last round", type: "string", fieldType: "text" },
    { name: "scout_hunt", label: "Scout: Hunt", type: "string", fieldType: "text" },
    { name: "scout_review", label: "Scout: Review lane", type: "string", fieldType: "text" },
    ...cols.filter((c) => !c.known).map((c) => ({ name: `scout_${slugOf(c.label)}`, label: `Scout: ${c.label}`, type: c.type === "number" || c.type === "rating" ? "number" : "string", fieldType: c.type === "number" || c.type === "rating" ? "number" : c.type === "notes" ? "textarea" : "text" })),
  ];
}

/** The mapping the dialog shows: Scout field → the CRM's field, and which "Scout:" fields would be new. */
export async function plan(userId: string, platform: CrmPlatform, huntId: string, companyIds: string[]) {
  const h = await one<HuntRow>("select * from hunts where id = $1 and user_id = $2", [huntId, userId]);
  if (!h) throw fail(404, "No such hunt.");
  const conn = await crmConn(userId, platform);
  const cos = (await q<CoRow>("select * from companies where hunt_id = $1 and id = any($2)", [huntId, companyIds])).rows;
  const ppl = (await q<PersonRow>("select * from people where company_id = any($1) and email is not null and check_status <> 'invalid'", [cos.map((c) => c.id)])).rows;
  const cols = columnsOf(h).filter((c) => !c.known);
  let already = 0, newFields: string[] = [], names: string[] = [];
  if (platform === "hubspot") {
    const fields = await fieldsOf(userId, conn, "hubspot", "companies");
    const have = new Set(fields.map((f) => f.name));
    newFields = scoutHubspotFields(cols).filter((f) => !have.has(f.name)).map((f) => f.label);
    for (const co of cos) {
      if (co.crm?.hubspot?.id) { already++; names.push(co.name); continue; }
      const r = await run(userId, conn, A.hubspot.searchCompanies, "HubSpot · Is this company already there?", { body: { filterGroups: [{ filters: [{ propertyName: "domain", operator: "EQ", value: co.domain }] }], properties: ["name"], limit: 1 } });
      if (r.ok && ((r.data as any)?.results ?? []).length) { already++; names.push(co.name); }
    }
  } else {
    const fields = await fieldsOf(userId, conn, "attio", "companies");
    const slugs = new Set(fields.map((f) => f.api_slug));
    newFields = ["Fit", "Stage", "Why them", ...cols.map((c) => c.label)].filter((l) => !slugs.has(`scout_${slugOf(l)}`));
    already = cos.filter((c) => c.crm?.attio?.id).length;
    names = cos.filter((c) => c.crm?.attio?.id).map((c) => c.name);
  }
  return {
    companies: cos.length, people: ppl.length, already, alreadyNames: names.slice(0, 4), newFields,
    list: `Scout · ${h.name}`,
    mapping: platform === "hubspot"
      ? [["Name · domain · website", "Company name · Company domain name · Website URL"], ["What they sell", "Description"], ["Team size · founded · HQ", "Number of employees · Year founded · City, Country"],
         ["Raised · stage", "Total money raised · Scout: Last round"], ...(cols.length ? [[cols.map((c) => c.label).join(" · "), cols.map((c) => `Scout: ${c.label}`).join(" · ")]] : []),
         ["Fit · why them · quotes", "A note on each company, with every quote and its page"], ["Person: email · name · title", "Email · First name · Last name · Job title"], ["Person's company", "Associated company"]]
      : [["Name · domain", "Name · Domains"], ["What they sell", "Description"], ["Team size · founded", "Employee range · Foundation date"],
         ["Fit · review lane · why them", "List entry: Fit · Stage · Why them"], ...(cols.length ? [[cols.map((c) => c.label).join(" · "), cols.map((c) => `List entry: ${c.label}`).join(" · ")]] : []),
         ["Quotes", "A note on each company, with every quote and its page"], ["Person: email · name · title", "Email addresses · Name · Job title"], ["Person's company", "Company (record reference)"]],
  };
}

// ---------------- HubSpot ----------------

async function pushHubspot(userId: string, conn: Connection, h: HuntRow & { crm?: any }, cos: CoRow[], ppl: PersonRow[], o: PushOpts): Promise<PushResult> {
  const res: PushResult = { platform: "hubspot", companies: { created: 0, updated: 0 }, people: { created: 0, updated: 0 }, listUrl: null, listName: null, errors: [], links: [] };
  const cols = columnsOf(h).filter((c) => !c.known);
  let coFields = new Set((await fieldsOf(userId, conn, "hubspot", "companies")).map((f) => f.name));
  if (o.createFields) {
    let made = false;
    for (const f of scoutHubspotFields(cols).filter((f) => !coFields.has(f.name))) {
      const r = await run(userId, conn, A.hubspot.createProp, `HubSpot · Create the field ${f.label}`, { pathParams: { objectType: "companies" }, body: { name: f.name, label: f.label, type: f.type, fieldType: f.fieldType, groupName: "companyinformation", description: "Filled by Scout from the company's own website." } });
      if (r.ok) made = true; else if (r.status !== 409) res.errors.push(`${f.label}: ${errOf(r)}`);
    }
    if (made) coFields = new Set((await fieldsOf(userId, conn, "hubspot", "companies", true)).map((f) => f.name));
  }
  const ctFields = new Set((await fieldsOf(userId, conn, "hubspot", "contacts")).map((f) => f.name));
  const acct = await run(userId, conn, A.hubspot.account, "HubSpot · Account (for record links)");
  const portal = acct.ok ? (acct.data as any)?.portalId : null;
  const ui = acct.ok ? ((acct.data as any)?.uiDomain ?? "app.hubspot.com") : "app.hubspot.com";
  const recUrl = (type: "0-1" | "0-2", id: string) => (portal ? `https://${ui}/contacts/${portal}/record/${type}/${id}` : null);
  const companyIds = new Map<string, string>();

  for (const co of cos) {
    const wanted = Object.keys(hubspotCompanyProps(co, h, cols, false));
    let id: string | null = co.crm?.hubspot?.id ?? null, current: Record<string, string | null> = {};
    const s = await run(userId, conn, A.hubspot.searchCompanies, "HubSpot · Find company by domain", { body: { filterGroups: [{ filters: [{ propertyName: "domain", operator: "EQ", value: co.domain }] }], properties: wanted.filter((k) => coFields.has(k)), limit: 1 } });
    const hit = s.ok ? ((s.data as any)?.results ?? [])[0] : null;
    if (hit) { id = String(hit.id); current = hit.properties ?? {}; }
    const props = Object.fromEntries(Object.entries(hubspotCompanyProps(co, h, cols, !hit)).filter(([k, v]) => coFields.has(k) && (!hit || o.overwrite || empty(current[k])) && !(hit && k === "domain")));
    if (hit) {
      if (Object.keys(props).length) {
        const r = await run(userId, conn, A.hubspot.updateCompany, "HubSpot · Fill in a company", { pathParams: { companyId: id! }, body: { properties: props } });
        if (!r.ok) { res.errors.push(`${co.name}: ${errOf(r)}`); continue; }
      }
      res.companies.updated++;
    } else {
      const r = await run(userId, conn, A.hubspot.createCompany, "HubSpot · Create a company", { body: { properties: props } });
      if (!r.ok) { res.errors.push(`${co.name}: ${errOf(r)}`); continue; }
      id = String((r.data as any)?.id ?? ""); res.companies.created++;
    }
    if (!id) continue;
    companyIds.set(co.id, id);
    // The evidence note, once per company.
    let noteId = co.crm?.hubspot?.noteId ?? null;
    if (!noteId) {
      const n = await run(userId, conn, A.hubspot.note, "HubSpot · Add Scout's evidence as a note", { body: { properties: { hs_note_body: noteText(co, h, cols).replace(/\n/g, "<br>"), hs_timestamp: new Date().toISOString() }, associations: [{ to: { id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 190 }] }] } });
      if (n.ok) noteId = String((n.data as any)?.id ?? "") || null; else res.errors.push(`${co.name} note: ${errOf(n)}`);
    }
    const url = recUrl("0-2", id);
    res.links.push({ companyId: co.id, url });
    await q("update companies set crm = crm || jsonb_build_object('hubspot', $2::jsonb) where id = $1", [co.id, JSON.stringify({ id, url, noteId, at: new Date().toISOString() })]);
  }

  // People: email is HubSpot's unique contact field, so a batch upsert never duplicates them.
  const mine = ppl.filter((p) => companyIds.has(p.company_id) && p.email);
  if (mine.length) {
    const s = await run(userId, conn, A.hubspot.searchContacts, "HubSpot · Which of these people are already there?", { body: { filterGroups: [{ filters: [{ propertyName: "email", operator: "IN", values: mine.map((p) => p.email!.toLowerCase()) }] }], properties: ["email", "firstname", "lastname", "jobtitle", "company", "website", "hs_linkedin_url", "lifecyclestage"], limit: 100 } });
    const existing = new Map<string, Record<string, string | null>>(((s.ok ? (s.data as any)?.results : []) ?? []).map((r: any) => [String(r.properties?.email ?? "").toLowerCase(), r.properties ?? {}]));
    const inputs = mine.map((p) => {
      const cur = existing.get(p.email!.toLowerCase());
      const co = cos.find((c) => c.id === p.company_id)!;
      const props = Object.fromEntries(Object.entries(hubspotContactProps(p, co, !cur)).filter(([k]) => ctFields.has(k) && (!cur || o.overwrite || empty(cur[k]) || k === "email")));
      return { id: p.email!.toLowerCase(), idProperty: "email", objectWriteTraceId: p.id, properties: props };
    });
    const u = await run(userId, conn, A.hubspot.upsertContacts, "HubSpot · Add or fill in people", { body: { inputs } });
    if (!u.ok && u.status !== 207) res.errors.push(`People: ${errOf(u)}`);
    for (const r of ((u.data as any)?.results ?? []) as any[]) {
      const email = String(r.properties?.email ?? "").toLowerCase();
      const p = mine.find((x) => x.email!.toLowerCase() === email);
      if (!p) continue;
      if (r.new) res.people.created++; else res.people.updated++;
      const cid = companyIds.get(p.company_id)!;
      const a = await run(userId, conn, A.hubspot.associate, "HubSpot · Link a person to their company", { pathParams: { fromObjectType: "contacts", fromObjectId: String(r.id), toObjectType: "companies", toObjectId: cid } });
      if (!a.ok) res.errors.push(`Link ${email}: ${errOf(a)}`);
      await q("update people set crm = crm || jsonb_build_object('hubspot', $2::jsonb) where id = $1", [p.id, JSON.stringify({ id: String(r.id), url: recUrl("0-1", String(r.id)), at: new Date().toISOString() })]);
    }
    for (const e of ((u.data as any)?.errors ?? []) as any[]) res.errors.push(`People: ${e.message ?? e.category ?? "error"}`);
  }

  // One list per hunt keeps the batch together.
  if (o.list && companyIds.size) {
    const makeList = async () => {
      const l = await run(userId, conn, A.hubspot.createList, "HubSpot · Create a list for this hunt", { body: { name: `Scout · ${h.name}`, objectTypeId: "0-2", processingType: "MANUAL" } });
      const id = l.ok ? String((l.data as any)?.list?.listId ?? (l.data as any)?.listId ?? "") || null : null;
      if (!id) { res.errors.push(`List: ${l.ok ? "no list id in the answer" : errOf(l)}`); return null; }
      await q("update hunts set crm = coalesce(crm, '{}'::jsonb) || jsonb_build_object('hubspot', jsonb_build_object('listId', $2::text)) where id = $1", [h.id, id]);
      return id;
    };
    const add = (listId: string) => run(userId, conn, A.hubspot.addToList, "HubSpot · Add the companies to the list", { pathParams: { listId }, body: [...companyIds.values()] });
    const saved: string | null = h.crm?.hubspot?.listId ?? null;
    let listId = saved ?? await makeList();
    let m = listId ? await add(listId) : null;
    // The list Scout made before was deleted in HubSpot: make a new one.
    if (m && !m.ok && saved && (m.status === 404 || /does not exist|not found/i.test(m.error ?? ""))) {
      listId = await makeList();
      m = listId ? await add(listId) : null;
    }
    if (m && !m.ok) res.errors.push(`List: ${errOf(m)}`);
    if (m?.ok && listId) { res.listName = `Scout · ${h.name}`; res.listUrl = portal ? `https://${ui}/contacts/${portal}/objectLists/${listId}` : null; }
  }
  return res;
}

// ---------------- Attio ----------------

const attioRange = (n: number | null) => n == null ? null : n <= 10 ? "1-10" : n <= 50 ? "11-50" : n <= 250 ? "51-250" : n <= 1000 ? "251-1K" : n <= 5000 ? "1K-5K" : n <= 10000 ? "5K-10K" : n <= 50000 ? "10K-50K" : "50K-100K";

async function pushAttio(userId: string, conn: Connection, h: HuntRow & { crm?: any }, cos: CoRow[], ppl: PersonRow[], o: PushOpts): Promise<PushResult> {
  const res: PushResult = { platform: "attio", companies: { created: 0, updated: 0 }, people: { created: 0, updated: 0 }, listUrl: null, listName: null, errors: [], links: [] };
  const cols = columnsOf(h).filter((c) => !c.known);
  const coSlugs = new Set((await fieldsOf(userId, conn, "attio", "companies")).map((f) => f.api_slug));
  const pSlugs = new Set((await fieldsOf(userId, conn, "attio", "people")).map((f) => f.api_slug));
  const recordIds = new Map<string, string>();

  for (const co of cos) {
    // 1. Find or make the company by its domain; the answer carries its current values.
    const a = await run(userId, conn, A.attio.assert, "Attio · Find or add a company by domain", { pathParams: { object: "companies" }, query: { matching_attribute: "domains" }, body: { data: { values: { domains: [co.domain] } } } });
    if (!a.ok) { res.errors.push(`${co.name}: ${errOf(a)}`); continue; }
    const rec = (a.data as any)?.data ?? {};
    const id = String(rec.id?.record_id ?? "");
    const cur = rec.values ?? {};
    const wasNew = empty(cur.name);
    const want: Record<string, unknown> = { name: co.name, description: co.sells ?? co.description, employee_range: attioRange(co.headcount), foundation_date: co.founded ? `${co.founded}-01-01` : null };
    const values = Object.fromEntries(Object.entries(want).filter(([k, v]) => v != null && coSlugs.has(k) && (wasNew || o.overwrite || empty(cur[k]))));
    if (Object.keys(values).length) {
      const b = await run(userId, conn, A.attio.assert, "Attio · Fill in a company", { pathParams: { object: "companies" }, query: { matching_attribute: "domains" }, body: { data: { values: { domains: [co.domain], ...values } } } });
      if (!b.ok) res.errors.push(`${co.name}: ${errOf(b)}`);
    }
    if (wasNew) res.companies.created++; else res.companies.updated++;
    recordIds.set(co.id, id);
    let noteId = co.crm?.attio?.noteId ?? null;
    if (!noteId && id) {
      const n = await run(userId, conn, A.attio.note, "Attio · Add Scout's evidence as a note", { body: { data: { parent_object: "companies", parent_record_id: id, title: `Scout research · ${h.name}`, format: "plaintext", content: noteText(co, h, cols) } } });
      if (n.ok) noteId = String((n.data as any)?.data?.id?.note_id ?? "") || null; else res.errors.push(`${co.name} note: ${errOf(n)}`);
    }
    const url = rec.web_url ?? null;
    res.links.push({ companyId: co.id, url });
    await q("update companies set crm = crm || jsonb_build_object('attio', $2::jsonb) where id = $1", [co.id, JSON.stringify({ id, url, noteId, at: new Date().toISOString() })]);
  }

  // People, matched on email, pointing at their company.
  for (const p of ppl.filter((x) => recordIds.has(x.company_id) && x.email)) {
    const first = await run(userId, conn, A.attio.assert, "Attio · Find or add a person by email", { pathParams: { object: "people" }, query: { matching_attribute: "email_addresses" }, body: { data: { values: { email_addresses: [p.email!.toLowerCase()] } } } });
    if (!first.ok) { res.errors.push(`${p.email}: ${errOf(first)}`); continue; }
    const rec = (first.data as any)?.data ?? {};
    const cur = rec.values ?? {};
    const wasNew = empty(cur.name) && empty(cur.job_title);
    const full = [p.first_name, p.last_name].filter(Boolean).join(" ");
    const want: Record<string, unknown> = {
      name: full ? [{ first_name: p.first_name ?? "", last_name: p.last_name ?? "", full_name: full }] : null, job_title: p.title, linkedin: p.linkedin,
      company: [{ target_object: "companies", target_record_id: recordIds.get(p.company_id) }],
    };
    const values = Object.fromEntries(Object.entries(want).filter(([k, v]) => v != null && pSlugs.has(k) && (wasNew || o.overwrite || empty(cur[k]))));
    if (Object.keys(values).length) {
      const b = await run(userId, conn, A.attio.assert, "Attio · Fill in a person", { pathParams: { object: "people" }, query: { matching_attribute: "email_addresses" }, body: { data: { values: { email_addresses: [p.email!.toLowerCase()], ...values } } } });
      if (!b.ok) { res.errors.push(`${p.email}: ${errOf(b)}`); continue; }
    }
    if (wasNew) res.people.created++; else res.people.updated++;
    await q("update people set crm = crm || jsonb_build_object('attio', $2::jsonb) where id = $1", [p.id, JSON.stringify({ id: String(rec.id?.record_id ?? ""), url: rec.web_url ?? null, at: new Date().toISOString() })]);
  }

  // A list per hunt, with Scout's fields on each entry.
  if (o.list && recordIds.size) {
    const slug = `scout_${slugOf(h.name)}`.slice(0, 50);
    const exists = async (l: string) => (await run(userId, conn, A.attio.attributes, "Attio · Is the hunt's list still there?", { pathParams: { target: "lists", identifier: l } })).ok;
    let list: string | null = h.crm?.attio?.list ?? null;
    // The list Scout made before was deleted in Attio: make it again.
    if (list && !(await exists(list))) list = null;
    if (!list) {
      const l = await run(userId, conn, A.attio.createList, "Attio · Create a list for this hunt", { body: { data: { name: `Scout · ${h.name}`, api_slug: slug, parent_object: "companies", workspace_access: "full-access", workspace_member_access: [] } } });
      // Made on another computer already: the slug is taken by Scout's own list, so use it.
      list = l.ok ? String((l.data as any)?.data?.api_slug ?? slug) : (await exists(slug)) ? slug : null;
      if (!list) res.errors.push(`List: ${errOf(l)}`);
      else await q("update hunts set crm = coalesce(crm, '{}'::jsonb) || jsonb_build_object('attio', jsonb_build_object('list', $2::text)) where id = $1", [h.id, list]);
    }
    if (list) {
      const want = [{ slug: "scout_fit", title: "Fit", type: "number" }, { slug: "scout_stage", title: "Stage", type: "text" }, { slug: "scout_why", title: "Why them", type: "text" },
        ...cols.map((c) => ({ slug: `scout_${slugOf(c.label)}`, title: c.label, type: c.type === "number" || c.type === "rating" ? "number" : "text" }))];
      let have = new Set((await fieldsOf(userId, conn, "attio", `list:${list}`).catch(() => [])).map((f: any) => f.api_slug));
      if (o.createFields) {
        for (const f of want.filter((x) => !have.has(x.slug))) {
          const r = await run(userId, conn, A.attio.createAttribute, `Attio · Create the list field ${f.title}`, { pathParams: { target: "lists", identifier: list }, body: { data: { title: f.title, api_slug: f.slug, type: f.type, description: "Filled by Scout from the company's own website.", is_required: false, is_unique: false, is_multiselect: false, config: {} } } });
          if (!r.ok && r.status !== 409) res.errors.push(`${f.title}: ${errOf(r)}`);
        }
        have = new Set((await fieldsOf(userId, conn, "attio", `list:${list}`, true).catch(() => [])).map((f: any) => f.api_slug));
      }
      for (const co of cos.filter((c) => recordIds.has(c.id))) {
        const vals: Record<string, unknown> = { scout_fit: co.fit, scout_stage: LANE[co.stage] ?? co.stage, scout_why: co.why?.slice(0, 1000) };
        for (const c of cols) { const v = valueOf(co, c); vals[`scout_${slugOf(c.label)}`] = c.type === "number" || c.type === "rating" ? (v == null ? null : Number(String(v).replace(/[^\d.]/g, "")) || null) : v; }
        const entry = Object.fromEntries(Object.entries(vals).filter(([k, v]) => v != null && v !== "" && have.has(k)));
        const e = await run(userId, conn, A.attio.entry, "Attio · Add a company to the hunt's list", { pathParams: { list }, body: { data: { parent_record_id: recordIds.get(co.id), parent_object: "companies", entry_values: entry } } });
        if (!e.ok) res.errors.push(`${co.name} list entry: ${errOf(e)}`);
        else res.listName = `Scout · ${h.name}`;
      }
    }
  }
  return res;
}

export async function push(userId: string, platform: CrmPlatform, huntId: string, companyIds: string[], o: PushOpts): Promise<PushResult> {
  const h = await one<HuntRow & { crm?: any }>("select * from hunts where id = $1 and user_id = $2", [huntId, userId]);
  if (!h) throw fail(404, "No such hunt.");
  const conn = await crmConn(userId, platform);
  const cos = (await q<CoRow>("select * from companies where hunt_id = $1 and id = any($2) order by fit desc nulls last", [huntId, companyIds])).rows;
  if (!cos.length) throw fail(400, "Pick the companies to push.");
  const ppl = (await q<PersonRow>("select * from people where company_id = any($1) and email is not null and check_status <> 'invalid'", [cos.map((c) => c.id)])).rows;
  const r = platform === "hubspot" ? await pushHubspot(userId, conn, h, cos, ppl, o) : await pushAttio(userId, conn, h, cos, ppl, o);
  await q("insert into crm_pushes (id, user_id, hunt_id, platform, companies, people, created, updated, errors, list_url) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    [newId("push"), userId, huntId, platform, cos.length, ppl.length, r.companies.created + r.people.created, r.companies.updated + r.people.updated, JSON.stringify(r.errors.slice(0, 50)), r.listUrl]);
  return r;
}

export function crmRoutes(app: App, requireUser: Need) {
  app.post("/api/crm/:platform/plan", async (c) => {
    const uid = await requireUser(c);
    const platform = c.req.param("platform") as CrmPlatform;
    if (platform !== "hubspot" && platform !== "attio") throw fail(404, "Scout pushes to HubSpot or Attio.");
    const b = (await c.req.json()) as { huntId?: string; companyIds?: string[] };
    return c.json(await plan(uid, platform, b.huntId ?? "", b.companyIds ?? []));
  });
  /** The push itself. Only the dialog's Push button reaches this. */
  app.post("/api/crm/:platform/push", async (c) => {
    const uid = await requireUser(c);
    const platform = c.req.param("platform") as CrmPlatform;
    if (platform !== "hubspot" && platform !== "attio") throw fail(404, "Scout pushes to HubSpot or Attio.");
    const b = (await c.req.json()) as { huntId?: string; companyIds?: string[]; list?: boolean; createFields?: boolean; overwrite?: boolean };
    return c.json(await push(uid, platform, b.huntId ?? "", (b.companyIds ?? []).slice(0, 200), { list: b.list !== false, createFields: !!b.createFields, overwrite: !!b.overwrite }));
  });
}

// Scout for AI apps: an MCP server at /mcp (Streamable HTTP, JSON answers) and the token the CLI
// and the stdio bridge use. Agents read hunts, companies and people, ask Scout's chat, and may
// start a run (the one tool that spends the person's app credits and AI usage).

import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, resolve } from "node:path";
import { HOME, ROOT, VERSION } from "./config.js";
import { one, q } from "./db.js";
import { chatTurn } from "./chat.js";
import { startRun, stageOf, type HuntRow } from "./engine/run.js";
import { columnsOf, extraFor, type Column, type Extra } from "./engine/columns.js";

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** A new sign-in for the CLI or one agent. Only its hash is kept in the database. */
export async function mintToken(userId: string, name: string): Promise<string> {
  const token = `sc_${randomBytes(24).toString("base64url")}`;
  await q("insert into cli_tokens (hash, user_id, name) values ($1,$2,$3)", [sha(token), userId, name]);
  return token;
}
export async function userForToken(token: string | undefined | null): Promise<string | null> {
  if (!token?.startsWith("sc_")) return null;
  const r = await one<{ user_id: string }>("update cli_tokens set last_used = now() where hash = $1 returning user_id", [sha(token)]);
  return r?.user_id ?? null;
}
/** The name a token was made for ("Claude Code", "Scout CLI on …"), shown on the chats it starts. */
export async function tokenName(token: string | undefined | null): Promise<string | null> {
  if (!token?.startsWith("sc_")) return null;
  return (await one<{ name: string }>("select name from cli_tokens where hash = $1", [sha(token)]))?.name ?? null;
}
export function pkceOk(verifier: string, challenge: string) { return createHash("sha256").update(verifier).digest("base64url") === challenge; }

const READ = { readOnlyHint: true, openWorldHint: false };
const TOOLS = [
  { name: "list_hunts", description: "The person's hunts (lead searches) in Scout: what each looks for, how many companies passed, people and emails found, and the latest run. Start here; the ids go to the other tools.",
    inputSchema: { type: "object", properties: {} }, annotations: READ },
  { name: "get_hunt", description: "One hunt in full: what it looks for, its rules and columns, the latest run, and its companies with every column value and the people found at each (with emails). Shows the companies that passed or are unclear unless include is \"all\".",
    inputSchema: { type: "object", properties: { hunt_id: { type: "string" }, include: { type: "string", enum: ["fits", "all"], description: "fits (default): passed and unclear companies. all: also the ones left out." }, limit: { type: "number", description: "Most companies to show (default 50, at most 200)." } }, required: ["hunt_id"] }, annotations: READ },
  { name: "search_companies", description: "Find companies in the person's hunts by words (name, domain, what they sell, location, why they fit, column values). Every word must match. Leave query empty to list the best fits.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, hunt_id: { type: "string", description: "Only this hunt." }, status: { type: "string", enum: ["passed", "unclear", "left_out", "any"], description: "Default: passed and unclear." }, limit: { type: "number" } } }, annotations: READ },
  { name: "get_company", description: "One company in full, by id: facts, each rule with the quote and page that shows it, column values with quotes, why it fits (or why it was left out), and its people with emails and how each email was checked.",
    inputSchema: { type: "object", properties: { company_id: { type: "string" } }, required: ["company_id"] }, annotations: READ },
  { name: "search_people", description: "Find people across all hunts by name, job title, seniority, department, email, company (name, domain, what it sells) or hunt name. Every word must match. Returns their email (and how it was checked), LinkedIn and company.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "e.g. \"head of growth\", \"cto fintech\", \"jane\". Empty lists everyone." }, hunt_id: { type: "string", description: "Only this hunt." }, with_email: { type: "boolean", description: "Only people with an email." }, limit: { type: "number" } } }, annotations: READ },
  { name: "ask", description: "A question about a hunt's leads, answered by Scout's chat with the person's own AI, citing the companies it names. Saved in that hunt's chats in Scout. Uses the newest hunt when hunt_id is left out.",
    inputSchema: { type: "object", properties: { question: { type: "string" }, hunt_id: { type: "string" } }, required: ["question"] }, annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: "run_hunt", description: "Start a run of a hunt: Scout looks for more companies, reads their sites and checks each against the hunt's rules. This spends the person's own app calls (Exa, Firecrawl) and AI usage, and takes a few minutes. Ask the person first. Follow progress with get_hunt.",
    inputSchema: { type: "object", properties: { hunt_id: { type: "string" } }, required: ["hunt_id"] }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } },
];

// ---------- words for an agent ----------

const STATUS: Record<string, string> = { passed: "Passed", unclear: "Unclear", left_out: "Left out", error: "Could not read", found: "Not read yet", reading: "Being read", judging: "Being checked" };
const CHECK: Record<string, string> = { verified_twice: "verified twice", verified: "verified", may_bounce: "may bounce", invalid: "invalid", unknown: "could not tell", unchecked: "not checked yet", checking: "being checked" };
const REVIEW: Record<string, string> = { kept: "kept", with_founder: "with a founder", skipped: "skipped" };
const money = (v: unknown) => { const n = Number(v); if (!n) return null; return n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${Math.round(n / 1e6)}M` : `$${Math.round(n / 1e3)}K`; };
const ago = (d: Date | string | null) => {
  if (!d) return "";
  const s = (Date.now() - new Date(d).getTime()) / 1000;
  return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};
const clip = (s: string | null | undefined, n: number) => { const t = (s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const lim = (v: unknown, d: number, max: number) => Math.max(1, Math.min(max, Math.floor(Number(v) || d)));
/** Each word as an ILIKE pattern, with % and _ taken literally. */
const words = (s: unknown) => String(s ?? "").toLowerCase().split(/\s+/).map((w) => w.replace(/^["']+|["',.;:!?]+$/g, "")).filter(Boolean).slice(0, 8).map((w) => `%${w.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
const MAX_TEXT = 60_000;
const cap = (s: string) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}\n… (cut here; ask for fewer with limit, or open one with get_company)` : s);
const NO_HUNTS = "No hunts yet. Open Scout and press New hunt to describe who you want to sell to.";

interface PersonRow { id: string; company_id: string; first_name: string | null; last_name: string | null; title: string | null; seniority: string | null; department: string | null; linkedin: string | null; email: string | null; email_source: string | null; check_status: string; check_source: string | null }
interface CompanyRow {
  id: string; hunt_id: string; name: string; domain: string; url: string; status: string; description: string | null; sells: string | null; founded: number | null; headcount: number | null;
  city: string | null; country: string | null; funding_total: string | null; last_round: string | null; last_round_date: string | null; built_with: string | null; built_with_quote: string | null; built_with_url: string | null;
  why: string | null; fit: number | null; rules: { rule: string; verdict: string; quote: string | null; url: string | null }[] | null; left_out_reason: string | null; extras: Extra[] | null; stage: string; people_status: string;
}

const fullName = (p: PersonRow) => [p.first_name, p.last_name].filter(Boolean).join(" ") || "Unknown name";
const personLine = (p: PersonRow) => [fullName(p), p.title, p.email ? `${p.email} (${CHECK[p.check_status] ?? p.check_status})` : "no email found", p.linkedin].filter(Boolean).join(" · ");

function companyHead(c: CompanyRow): string {
  const parts = [`[${c.id}] ${c.name} (${c.domain})`, STATUS[c.status] ?? c.status];
  if (c.fit != null) parts.push(`fit ${c.fit}`);
  const st = stageOf(c.last_round); if (st) parts.push(st);
  const m = money(c.funding_total); if (m) parts.push(`raised ${m}`);
  const loc = [c.city, c.country].filter(Boolean).join(", "); if (loc) parts.push(`HQ ${loc}`);
  if (c.headcount) parts.push(`team ${c.headcount}`);
  if (REVIEW[c.stage]) parts.push(`review: ${REVIEW[c.stage]}`);
  return parts.join(" · ");
}
function columnLines(c: CompanyRow, h: HuntRow, cols: Column[], quotes: boolean): string[] {
  const out: string[] = [];
  const rules = Array.isArray(c.rules) ? c.rules.slice(0, h.must_haves.length || undefined) : [];
  if (rules.length) {
    if (quotes) for (const [i, r] of rules.entries()) out.push(`${h.must_labels?.[i] ?? r.rule}: ${r.verdict === "pass" ? "yes" : r.verdict === "fail" ? "no" : "unclear"}${r.quote ? ` · "${clip(r.quote, 220)}"` : ""}${r.url ? ` (${r.url})` : ""}`);
    else out.push(`Rules: ${rules.map((r, i) => `${h.must_labels?.[i] ?? r.rule}: ${r.verdict === "pass" ? "yes" : r.verdict === "fail" ? "no" : "unclear"}`).join("; ")}`);
  }
  if (c.built_with && c.built_with !== "Not seen") out.push(`${h.provider?.label ?? "Built with"}: ${c.built_with}${quotes && c.built_with_quote ? ` · "${clip(c.built_with_quote, 200)}"` : ""}${quotes && c.built_with_url ? ` (${c.built_with_url})` : ""}`);
  for (const col of cols) {
    let v: string | null = null; let e: Extra | undefined;
    if (col.known === "headcount") v = c.headcount ? String(c.headcount) : null;
    else if (col.known === "founded") v = c.founded ? String(c.founded) : null;
    else if (col.known === "last_round") v = c.last_round;
    else if (col.known === "last_round_date") v = c.last_round_date;
    else { e = extraFor(c.extras, col); v = e?.value ?? (e?.tried ? "not found" : null); }
    if (v) out.push(`${col.label}: ${v}${quotes && e?.quote ? ` · "${clip(e.quote, 200)}"` : ""}${quotes && e?.url ? ` (${e.url})` : ""}`);
  }
  return out;
}
async function huntFor(userId: string, id: unknown): Promise<HuntRow> {
  const h = await one<HuntRow>("select * from hunts where id = $1 and user_id = $2 and deleted_at is null", [String(id ?? ""), userId]);
  if (!h) throw new Error((await one("select 1 from hunts where user_id = $1", [userId])) ? "No hunt with that id. list_hunts shows the ids." : NO_HUNTS);
  return h;
}
async function peopleOf(companyIds: string[]): Promise<Map<string, PersonRow[]>> {
  const m = new Map<string, PersonRow[]>();
  if (!companyIds.length) return m;
  const rows = (await q<PersonRow>("select * from people where company_id = any($1) order by created_at", [companyIds])).rows;
  for (const p of rows) m.set(p.company_id, [...(m.get(p.company_id) ?? []), p]);
  return m;
}
const COMPANY_ORDER = "case co.status when 'passed' then 0 when 'unclear' then 1 when 'error' then 2 when 'judging' then 3 when 'reading' then 4 when 'found' then 5 else 6 end, co.fit desc nulls last, co.created_at";

async function runTool(userId: string, name: string, args: Record<string, unknown>, agentName: string | null = null): Promise<string> {
  if (name === "list_hunts") {
    const rows = (await q<{ id: string; name: string; prompt: string; created_at: Date; companies: string; passed: string; unclear: string; people: string; emails: string; run_status: string | null; run_phase: string | null; started_at: Date | null; finished_at: Date | null; run_error: string | null }>(
      `select h.id, h.name, h.prompt, h.created_at,
         (select count(*) from companies where hunt_id = h.id) companies,
         (select count(*) from companies where hunt_id = h.id and status = 'passed') passed,
         (select count(*) from companies where hunt_id = h.id and status in ('unclear','error')) unclear,
         (select count(*) from people where hunt_id = h.id) people,
         (select count(*) from people where hunt_id = h.id and email is not null) emails,
         r.status run_status, r.phase run_phase, r.started_at, r.finished_at, r.error run_error
       from hunts h left join lateral (select * from runs where hunt_id = h.id order by started_at desc limit 1) r on true
       where h.user_id = $1 and h.deleted_at is null order by h.created_at desc`, [userId])).rows;
    if (!rows.length) return NO_HUNTS;
    return rows.map((r) => {
      const run = !r.run_status ? "never run" : r.run_status === "running" ? `running now (${r.run_phase})` : `last run ${r.run_status === "done" ? "finished" : r.run_status} ${ago(r.finished_at ?? r.started_at)}${r.run_error ? `: ${clip(r.run_error, 120)}` : ""}`;
      return `- [${r.id}] ${r.name} · ${r.passed} passed, ${r.unclear} unclear of ${r.companies} found · ${r.people} people, ${r.emails} with email · ${run}\n  Looking for: ${clip(r.prompt, 200)}`;
    }).join("\n");
  }

  if (name === "get_hunt") {
    const h = await huntFor(userId, args.hunt_id);
    const cols = columnsOf(h);
    const all = String(args.include ?? "fits") === "all";
    const limit = lim(args.limit, 50, 200);
    const counts = (await q<{ status: string; n: string }>("select status, count(*) n from companies where hunt_id = $1 group by status", [h.id])).rows;
    const n = (s: string) => Number(counts.find((x) => x.status === s)?.n ?? 0);
    const total = counts.reduce((a, x) => a + Number(x.n), 0);
    const cos = (await q<CompanyRow>(`select * from companies co where hunt_id = $1 ${all ? "" : "and status in ('passed','unclear','error')"} order by ${COMPANY_ORDER} limit $2`, [h.id, limit])).rows;
    const ppl = await peopleOf(cos.map((c) => c.id));
    const run = await one<{ id: string; status: string; phase: string; found: number; read: number; passed: number; left_out: number; unclear: number; people: number; emails: number; error: string | null; note: string | null; started_at: Date; finished_at: Date | null }>(
      "select * from runs where hunt_id = $1 order by started_at desc limit 1", [h.id]);
    const head = [
      `Hunt: ${h.name} [${h.id}]`,
      `Looking for: ${h.prompt}`,
      h.must_haves.length ? `Rules a company must pass: ${h.must_haves.map((r, i) => `${i + 1}. ${r}`).join(" ")}` : null,
      h.nice_to_haves.length ? `Nice to have: ${h.nice_to_haves.join("; ")}` : null,
      h.titles.length ? `People wanted: ${h.titles.join(", ")}` : null,
      [h.countries.length ? `Countries: ${h.countries.join(", ")}` : null, h.stages.length ? `Stages: ${h.stages.join(", ")}` : null, h.employees_min != null || h.employees_max != null ? `Team size: ${h.employees_min ?? "any"} to ${h.employees_max ?? "any"}` : null].filter(Boolean).join(" · ") || null,
      `Columns: What they sell, Stage, Raised, HQ${h.must_labels?.length ? `, ${h.must_labels.join(", ")}` : ""}, ${h.provider?.label ?? "Built with"}${cols.length ? `, ${cols.map((c) => (c.known ? c.label : `${c.label} (${c.question})`)).join(", ")}` : ""}, People, Fit`,
      run ? `Latest run [${run.id}]: ${run.status === "running" ? `running now, ${run.phase}` : run.status} · ${run.found} found, ${run.read} read, ${run.passed} passed, ${run.left_out} left out, ${run.unclear} unclear, ${run.people} people, ${run.emails} emails · started ${ago(run.started_at)}${run.error ? ` · ${clip(run.error, 200)}` : run.status === "running" && run.note ? ` · ${clip(run.note, 160)}` : ""}` : "Not run yet.",
      `Companies: ${n("passed")} passed, ${n("unclear") + n("error")} unclear, ${n("left_out")} left out, ${total} in all.${cos.length < (all ? total : n("passed") + n("unclear") + n("error")) ? ` Showing ${cos.length}.` : ""}`,
    ].filter(Boolean).join("\n");
    if (!cos.length) return `${head}\n\n${total ? "None passed or unclear yet. Use include \"all\" to see the ones left out." : "No companies yet. run_hunt starts a run."}`;
    const body = cos.map((c) => {
      const lines = [`- ${companyHead(c)}`];
      if (c.sells) lines.push(`    Sells: ${clip(c.sells, 200)}`);
      for (const l of columnLines(c, h, cols, false)) lines.push(`    ${l}`);
      const ps = ppl.get(c.id) ?? [];
      if (ps.length) lines.push(`    People: ${ps.map(personLine).join("; ")}`);
      if (c.status === "left_out" && c.left_out_reason) lines.push(`    Left out because: ${clip(c.left_out_reason, 200)}`);
      else if (c.why) lines.push(`    Why: ${clip(c.why, 260)}`);
      return lines.join("\n");
    }).join("\n");
    return cap(`${head}\n\n${body}`);
  }

  if (name === "search_companies") {
    const w = words(args.query);
    const status = String(args.status ?? "fits");
    const params: unknown[] = [userId];
    const where = ["co.user_id = $1", "h.deleted_at is null"];
    if (args.hunt_id) { params.push(String(args.hunt_id)); where.push(`co.hunt_id = $${params.length}`); }
    if (status === "passed" || status === "unclear" || status === "left_out") { params.push(status === "unclear" ? ["unclear", "error"] : [status]); where.push(`co.status = any($${params.length})`); }
    else if (status !== "any") where.push("co.status in ('passed','unclear','error')");
    for (const x of w) { params.push(x); where.push(`concat_ws(' ', co.name, co.domain, co.sells, co.description, co.why, co.city, co.country, co.built_with, co.last_round, co.left_out_reason, co.extras::text) ilike $${params.length}`); }
    params.push(lim(args.limit, 20, 100));
    const rows = (await q<CompanyRow & { hunt_name: string }>(`select co.*, h.name hunt_name from companies co join hunts h on h.id = co.hunt_id where ${where.join(" and ")} order by ${COMPANY_ORDER} limit $${params.length}`, params)).rows;
    if (!rows.length) {
      if (!(await one("select 1 from hunts where user_id = $1", [userId]))) return NO_HUNTS;
      if (!(await one("select 1 from companies where user_id = $1", [userId]))) return "No companies yet. Run a hunt first (run_hunt, or Find companies in Scout).";
      return `No companies matched${w.length ? ` "${String(args.query)}"` : ""}${status === "any" ? "" : " among the ones that passed or are unclear"}. Try fewer words${status === "any" ? "" : ", or status \"any\""}.`;
    }
    const ppl = await peopleOf(rows.map((r) => r.id));
    return cap(rows.map((c) => `- ${companyHead(c)} · hunt: ${c.hunt_name}${c.sells ? `\n    Sells: ${clip(c.sells, 180)}` : ""}${(ppl.get(c.id) ?? []).length ? `\n    People: ${(ppl.get(c.id) ?? []).length}, ${(ppl.get(c.id) ?? []).filter((p) => p.email).length} with email` : ""}`).join("\n"));
  }

  if (name === "get_company") {
    const c = await one<CompanyRow>("select * from companies where id = $1 and user_id = $2", [String(args.company_id ?? ""), userId]);
    if (!c) return "No company with that id. search_companies or get_hunt show the ids.";
    const h = (await one<HuntRow>("select * from hunts where id = $1", [c.hunt_id]))!;
    const ps = (await peopleOf([c.id])).get(c.id) ?? [];
    const out = [
      companyHead(c),
      `Website: ${c.url}`,
      `Hunt: ${h.name} [${h.id}]`,
      c.sells ? `Sells: ${c.sells}` : null,
      c.description ? `Directory description: ${clip(c.description, 600)}` : null,
      [c.founded ? `Founded ${c.founded}` : null, c.last_round ? `Last round: ${c.last_round}${c.last_round_date ? ` (${c.last_round_date})` : ""}` : null].filter(Boolean).join(" · ") || null,
      ...columnLines(c, h, columnsOf(h), true),
      c.status === "left_out" && c.left_out_reason ? `Left out because: ${c.left_out_reason}` : c.why ? `Why them: ${c.why}` : null,
      "",
      ps.length ? `People (${ps.length}):\n${ps.map((p) => `- [${p.id}] ${personLine(p)}${p.email_source ? ` · email from ${p.email_source}` : ""}${p.check_source ? `, checked with ${p.check_source}` : ""}`).join("\n")}`
        : c.people_status === "none_found" ? "People: Scout looked and found nobody with the titles the hunt wants." : "People: none yet. In Scout, press Find people on this company (uses Apollo or Hunter credits).",
    ];
    return cap(out.filter((x) => x !== null).join("\n"));
  }

  if (name === "search_people") {
    const w = words(args.query);
    const params: unknown[] = [userId];
    const where = ["p.user_id = $1", "h.deleted_at is null"];
    if (args.hunt_id) { params.push(String(args.hunt_id)); where.push(`p.hunt_id = $${params.length}`); }
    if (args.with_email === true) where.push("p.email is not null");
    for (const x of w) { params.push(x); where.push(`concat_ws(' ', p.first_name, p.last_name, p.title, p.seniority, p.department, p.email, co.name, co.domain, co.sells, h.name) ilike $${params.length}`); }
    params.push(lim(args.limit, 25, 200));
    const rows = (await q<PersonRow & { company_name: string; company_domain: string; hunt_name: string }>(
      `select p.*, co.name company_name, co.domain company_domain, h.name hunt_name from people p join companies co on co.id = p.company_id join hunts h on h.id = p.hunt_id
       where ${where.join(" and ")} order by (p.email is null), co.fit desc nulls last, p.created_at limit $${params.length}`, params)).rows;
    if (!rows.length) {
      if (!(await one("select 1 from hunts where user_id = $1", [userId]))) return NO_HUNTS;
      if (!(await one("select 1 from people where user_id = $1", [userId]))) return "No people yet. In Scout, open a hunt's companies and press Find people (uses Apollo or Hunter credits).";
      return `Nobody matched${w.length ? ` "${String(args.query)}"` : ""}. Try fewer words, a company name, or a title like "founder".`;
    }
    return cap(rows.map((p) => `- ${personLine(p)}\n    at ${p.company_name} (${p.company_domain}) · hunt: ${p.hunt_name} · [person ${p.id}] [company ${p.company_id}]`).join("\n"));
  }

  if (name === "ask") {
    const question = String(args.question ?? "").trim().slice(0, 2000);
    if (!question) throw new Error("Ask a question.");
    const h = args.hunt_id ? await huntFor(userId, args.hunt_id) : await one<HuntRow>("select * from hunts where user_id = $1 and deleted_at is null order by created_at desc limit 1", [userId]);
    if (!h) return NO_HUNTS;
    // What the person would see on the Passed and Unclear tabs, best fits first; the chat can ask for the rest.
    const ids = (await q<{ id: string }>("select id from companies where hunt_id = $1 and status in ('passed','unclear','error') order by fit desc nulls last, created_at limit 80", [h.id])).rows.map((r) => r.id);
    const r = await chatTurn(userId, h, question, { view: { ids, label: "the Passed and Unclear tabs", sort: "fit" }, source: agentName ?? "An AI app" });
    if (r.error) throw new Error(r.error);
    const cites = r.citations.length ? `\n\nSources:\n${r.citations.map((c) => `[${c.n}] ${c.name} (${c.domain}) [${c.companyId}]`).join("\n")}` : "";
    const ideas = r.proposals.map((p) => p.kind === "add_column" ? `add a column "${p.label}" (${p.question})` : p.kind === "show" ? `show only: ${p.label}` : p.kind === "sort" ? `sort by ${p.by}` : p.kind === "run_again" ? "run the hunt again" : `${p.kind.replace("_", " ")} for ${p.ids.length} ${p.ids.length === 1 ? "company" : "companies"}`);
    return `About hunt ${h.name} [${h.id}], answered by ${r.ai}:\n\n${r.text}${cites}${ideas.length ? `\n\nSuggested, waiting in Scout's chat panel for the person's click: ${ideas.join("; ")}.` : ""}${r.followups.length ? `\n\nThey might ask next: ${r.followups.join(" | ")}` : ""}`;
  }

  if (name === "run_hunt") {
    const h = await huntFor(userId, args.hunt_id);
    const already = await one<{ id: string }>("select id from runs where hunt_id = $1 and status = 'running' limit 1", [h.id]);
    if (already) return `${h.name} is already running [${already.id}]. get_hunt shows its progress.`;
    const runId = await startRun(userId, h.id);
    return `Started a run of ${h.name} [${runId}]. Scout is looking for more companies with the person's connected apps (Exa, Firecrawl) and reading each site with their AI; this spends their app calls and AI usage and takes a few minutes. get_hunt shows progress; people and emails are a separate step the person starts in Scout.`;
  }
  throw new Error(`No tool called ${name}`);
}

/** One JSON-RPC message, answered. */
export async function handleMcp(userId: string, msg: { jsonrpc: string; id?: number | string; method: string; params?: Record<string, unknown> }, agentName: string | null = null) {
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    case "initialize": return ok({ protocolVersion: (msg.params?.protocolVersion as string) ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "scout", version: VERSION },
      instructions: "Scout is the person's lead finder: hunts (who they want to sell to), the companies each hunt found with a quote for every rule, and the people and checked emails at each. Start with list_hunts. Everything is read only except run_hunt, which spends the person's app calls and AI usage: ask first." });
    case "notifications/initialized": return null;
    case "ping": return ok({});
    case "tools/list": return ok({ tools: TOOLS });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      try { return ok({ content: [{ type: "text", text: await runTool(userId, name, (msg.params?.arguments ?? {}) as Record<string, unknown>, agentName) }] }); }
      catch (e) { return ok({ content: [{ type: "text", text: (e as Error).message }], isError: true }); }
    }
    default: return msg.id === undefined ? null : { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Unknown method ${msg.method}` } };
  }
}

// ---------- adding Scout to an AI app ----------

export const AGENTS = ["claude-code", "codex", "cursor", "claude-desktop"] as const;
export type Agent = (typeof AGENTS)[number];
const NAMES: Record<Agent, string> = { "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor", "claude-desktop": "Claude Desktop" };
const agentFile = (a: Agent) => resolve(HOME, "agents", `${a}.json`);
const which = (bin: string) => { const r = spawnSync("which", [bin], { encoding: "utf8" }); return r.status === 0 ? r.stdout.trim() : null; };
/**
 * The command an agent runs to reach Scout: `cli/bin/scout-mcp` in this copy of the repo, by its
 * absolute path. It is a small sh launcher that finds a Node 22+ each time it starts (SCOUT_NODE,
 * PATH, Homebrew, /usr/local, Volta, fnm, nvm), so a Node upgrade never breaks the entry. The
 * config only names the command; the agent's sign-in stays in ~/.scout/agents. On Windows
 * (unverified), `node` from PATH with the absolute CLI script.
 */
export function bridge(a: Agent): { command: string; args: string[] } {
  if (process.platform === "win32") return { command: "node", args: [resolve(ROOT, "cli/bin/scout.mjs"), "mcp", "--agent", a] };
  return { command: resolve(ROOT, "cli/bin/scout-mcp"), args: ["--agent", a] };
}
function jsonEdit(file: string, fn: (j: Record<string, unknown>) => void) {
  let j: Record<string, unknown> = {};
  if (existsSync(file)) { const raw = readFileSync(file, "utf8"); writeFileSync(`${file}.scout-backup`, raw); try { j = JSON.parse(raw) as Record<string, unknown>; } catch { j = {}; } }
  fn(j);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(j, null, 2));
}
const CONFIG: Partial<Record<Agent, string>> = {
  cursor: resolve(os.homedir(), ".cursor", "mcp.json"),
  "claude-desktop": process.platform === "darwin" ? resolve(os.homedir(), "Library/Application Support/Claude/claude_desktop_config.json") : resolve(os.homedir(), ".config/Claude/claude_desktop_config.json"),
};
export function agentStatus() {
  return AGENTS.map((a) => {
    const signedIn = existsSync(agentFile(a));
    let installed = false; let available = true;
    if (a === "claude-code") { const b = which("claude"); available = !!b; if (b) installed = spawnSync(b, ["mcp", "get", "scout"], { encoding: "utf8", timeout: 8000 }).status === 0; }
    else if (a === "codex") { const b = which("codex"); available = !!b; if (b) installed = spawnSync(b, ["mcp", "get", "scout"], { encoding: "utf8", timeout: 8000 }).status === 0; }
    else { const f = CONFIG[a]!; available = existsSync(dirname(f)); try { installed = !!(JSON.parse(readFileSync(f, "utf8")) as { mcpServers?: Record<string, unknown> }).mcpServers?.scout; } catch { installed = false; } }
    return { id: a, name: NAMES[a], available, installed: installed && signedIn };
  });
}
export async function installAgent(userId: string, a: Agent): Promise<{ ok: boolean; message: string }> {
  // The agent's own sign-in, kept in ~/.scout/agents with mode 0600. Its config only names the command.
  const token = await mintToken(userId, NAMES[a]);
  mkdirSync(resolve(HOME, "agents"), { recursive: true });
  writeFileSync(agentFile(a), JSON.stringify({ token }), { mode: 0o600 });
  try { chmodSync(agentFile(a), 0o600); } catch { /* best effort */ }
  const { command, args } = bridge(a);
  if (a === "claude-code" || a === "codex") {
    const b = which(a === "claude-code" ? "claude" : "codex");
    if (!b) return { ok: false, message: `${NAMES[a]} is not installed on this computer.` };
    spawnSync(b, ["mcp", "remove", "scout", ...(a === "claude-code" ? ["--scope", "user"] : [])], { encoding: "utf8", timeout: 15000 });
    const add = a === "claude-code" ? ["mcp", "add", "--scope", "user", "scout", "--", command, ...args] : ["mcp", "add", "scout", "--", command, ...args];
    const r = spawnSync(b, add, { encoding: "utf8", timeout: 20000 });
    if (r.status !== 0) return { ok: false, message: (r.stderr || r.stdout || "It did not accept the server.").trim().slice(0, 300) };
    return { ok: true, message: `Added to ${NAMES[a]}. Open a new session and ask "who are the best fits in my latest hunt?".` };
  }
  jsonEdit(CONFIG[a]!, (j) => { const s = (j.mcpServers ?? {}) as Record<string, unknown>; s.scout = { command, args }; j.mcpServers = s; });
  return { ok: true, message: `Added to ${NAMES[a]}. Restart it to see Scout's tools.` };
}

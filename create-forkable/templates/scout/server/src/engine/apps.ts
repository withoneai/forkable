// Which connected app does which job.
//
// A job (find companies, read a site, find people, check an email) lists the apps that
// can do it, best first. Scout uses the first one the person connected. When an app
// refuses for a reason that will not change this run (plan without API access, out of
// credits, outside the grant), Scout notes it and moves to the next app that can do the
// job. Adding an app means adding one adapter here; nothing else changes.

import { one } from "../db.js";
import { call, type CallResult, type Connection } from "../one.js";

export interface Candidate {
  domain: string; name: string; url: string; description: string | null;
  founded: number | null; headcount: number | null; city: string | null; country: string | null;
  fundingTotal: number | null; lastRound: string | null; lastRoundDate: string | null;
}
export interface Page { url: string; markdown: string; links: string[] }
export interface FoundPerson {
  firstName: string | null; lastName: string | null; title: string | null; seniority: string | null; department: string | null;
  linkedin: string | null; email: string | null; emailConfidence: number | null; emailVerified: boolean; source: string;
  /** The company's LinkedIn page, when Apollo's answer about this person included it (no extra call). */
  orgLinkedin?: string | null;
}
export type Check = { status: "valid" | "invalid" | "catch_all" | "unknown"; detail: string | null };

export interface Ctx { userId: string; runId: string | null; conns: Connection[]; note: (l: string) => void; waiting?: (app: string | null, until: Date | null) => void }

export const ACTIONS = {
  exaSearch: "conn_mod_def::GLnP1aajcpM::B9YzjETpQGWIsmbugYJXJQ",
  firecrawlMap: "conn_mod_def::GJ2dOGF2UaM::fHokZ8K7RmCeCvjmrX7ApA",
  firecrawlScrape: "conn_mod_def::GJ2dOxYafzY::oV-TiF9nTQWwk8sfh0z0Nw",
  firecrawlSearch: "conn_mod_def::GJ2dPF9ibb0::W3SEmo9KREuvE1qqrbDSpg",
  apolloPeople: "conn_mod_def::GJz2AmtsIH8::-KnLbk4nSHurCgEJXsodwA",
  apolloMatch: "conn_mod_def::GJz1-5Pqiyg::USYoxmHNRM2-z8l50tKI_w",
  /** GET /api/v1/webhook_result/{requestId}: the answer to a phone lookup made with poll_only (0 credits). */
  apolloPollResult: "conn_mod_def::GOTIWOEYrOA::wtAKbmG6QQq35EmnakbzCw",
  hunterDomain: "conn_mod_def::GKHsq6FmWMA::C-7oeOcBR4OdY0XWCKWglQ",
  hunterVerify: "conn_mod_def::GKHsrEOOBQg::cV6dy4XITlSBL97UlSc3QQ",
  zeroBounceValidate: "conn_mod_def::GMzU1XEB08A::LcXqwoxDRcqvJBN07O5LNg",
} as const;

/** The jobs, and the apps that can do each, best first. */
export const JOBS = {
  find: ["exa", "firecrawl"],
  read: ["firecrawl"],
  people: ["apollo", "hunter"],
  check: ["zero-bounce", "hunter"],
  send: ["gmail"],
  crm: ["hubspot", "attio"],
} as const;
export type Job = keyof typeof JOBS;
export const JOB_LABELS: Record<Job, string> = { find: "Finds companies", read: "Reads their sites", people: "Finds people and emails", check: "Checks emails", send: "Sends the emails you write", crm: "Gets your leads into your CRM" };

/** Apps that refused for the rest of this server's life (plan, credits). Keyed by user + platform. */
const benched = new Map<string, string>();
/** Why an app (or one connection of it) is set aside, when every connection of it is. */
export const benchedReason = (userId: string, platform: string, keys?: string[]) => {
  if (keys?.length) return keys.every((k) => benched.has(`${userId}:${k}`)) ? benched.get(`${userId}:${keys[0]}`) ?? null : null;
  return benched.get(`${userId}:${platform}`) ?? null;
};
const bench = (ctx: Ctx, c: Connection, why: string) => {
  benched.set(`${ctx.userId}:${c.key}`, why);
  if (!ctx.conns.some((x) => x.platform === c.platform && !benched.has(`${ctx.userId}:${x.key}`))) benched.set(`${ctx.userId}:${c.platform}`, why);
  ctx.note(`${c.title}: ${why}`);
};
export const clearBench = (userId: string) => { for (const k of [...benched.keys()]) if (k.startsWith(`${userId}:`)) benched.delete(k); };

/** Is this a refusal that will not go away by retrying? */
function lasting(r: CallResult): string | null {
  const text = `${r.error ?? ""} ${JSON.stringify(r.data ?? "").slice(0, 400)}`;
  if (r.blocked) return "outside what you allowed Scout to do";
  if (/API_INACCESSIBLE|not included in your .*plan|ENDPOINT_ACCESS_DENIED/i.test(text)) return "your plan on this app has no API access";
  if (/ran out of credits|insufficient credits|not enough credits|no credits|exceeded your|usage limit|quota/i.test(text) || r.status === 402) return "out of credits";
  if (r.status === 401) return "the app's key was refused";
  return null;
}

/** The connected apps for a job, in order, minus any benched ones. */
export function appsFor(ctx: Ctx, job: Job): Connection[] {
  const out: Connection[] = [];
  for (const p of JOBS[job]) for (const c of ctx.conns.filter((x) => x.platform === p)) if (!benched.has(`${ctx.userId}:${c.key}`)) out.push(c);
  return out;
}

/** Calls per app in flight at once: free plans rate-limit hard (Firecrawl free: about 10 a minute). */
const LIMITS: Record<string, number> = { firecrawl: 2, exa: 3, hunter: 2, "zero-bounce": 2, apollo: 2 };
const inflight = new Map<string, number>();
const waiting = new Map<string, (() => void)[]>();
/** When an app says "wait", every caller of that app waits together instead of retrying alone. */
const pausedUntil = new Map<string, number>();
/**
 * Spacing between calls to one app, learned from its first refusal: an app that said "too many
 * requests" gets its calls spread evenly from then on (Firecrawl free: 10 a minute, so one every
 * ~6.5s), so the run moves steadily instead of stopping and starting. An app that never refuses
 * (a paid plan) is never slowed down.
 */
const spacing = new Map<string, number>();
const nextStart = new Map<string, number>();
const SPACING_AFTER_LIMIT: Record<string, number> = { firecrawl: 6500 };
async function gate<T>(platform: string, fn: () => Promise<T>): Promise<T> {
  const max = LIMITS[platform] ?? 3;
  for (let until = pausedUntil.get(platform) ?? 0; until > Date.now(); until = pausedUntil.get(platform) ?? 0) await new Promise((r) => setTimeout(r, until - Date.now() + 50));
  const gap = spacing.get(platform) ?? 0;
  if (gap) {
    const at = Math.max(Date.now(), nextStart.get(platform) ?? 0);
    nextStart.set(platform, at + gap);
    if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()));
  }
  while ((inflight.get(platform) ?? 0) >= max) await new Promise<void>((r) => waiting.set(platform, [...(waiting.get(platform) ?? []), r]));
  inflight.set(platform, (inflight.get(platform) ?? 0) + 1);
  try { return await fn(); } finally {
    inflight.set(platform, (inflight.get(platform) ?? 1) - 1);
    const w = waiting.get(platform) ?? [];
    w.shift()?.();
    waiting.set(platform, w);
  }
}

/** Seconds a rate limit asks us to wait, or null when it is not a rate limit. */
function retryAfter(r: CallResult): number | null {
  const text = `${r.error ?? ""} ${typeof r.data === "string" ? r.data : JSON.stringify(r.data ?? "").slice(0, 600)}`;
  if (r.status !== 429 && !/rate limit|too many requests/i.test(text)) return null;
  const m = text.match(/retry after (\d+)\s*s/i) ?? text.match(/(\d+)\s*seconds?/i);
  return Math.min(65, Math.max(5, m ? Number(m[1]) + 2 : 20));
}

async function run(ctx: Ctx, c: Connection, actionId: string, label: string, body?: unknown, query?: Record<string, string | string[]>): Promise<CallResult> {
  let r = await gate(c.platform, () => call(ctx.userId, ctx.runId, c, { platform: c.platform, actionId, label, body, query }));
  for (let attempt = 0; attempt < 3 && !r.ok; attempt++) {
    const wait = retryAfter(r);
    if (wait == null) break;
    spacing.set(c.platform, Math.max(spacing.get(c.platform) ?? 0, SPACING_AFTER_LIMIT[c.platform] ?? 3000));
    const until = Date.now() + wait * 1000;
    if ((pausedUntil.get(c.platform) ?? 0) < until) pausedUntil.set(c.platform, until);
    ctx.waiting?.(c.title, new Date(pausedUntil.get(c.platform)!));
    r = await gate(c.platform, () => call(ctx.userId, ctx.runId, c, { platform: c.platform, actionId, label, body, query }));
    if (r.ok) ctx.waiting?.(null, null);
  }
  if (!r.ok) {
    const why = lasting(r);
    if (why) bench(ctx, c, why);
  }
  return r;
}

export const domainOf = (url: string): string | null => {
  try { return new URL(url.startsWith("http") ? url : `https://${url}`).hostname.replace(/^www\./, "").toLowerCase(); } catch { return null; }
};

// ---------- find companies ----------

export async function findCompanies(ctx: Ctx, query: string, limit: number): Promise<Candidate[] | null> {
  for (const c of appsFor(ctx, "find")) {
    if (c.platform === "exa") {
      const r = await run(ctx, c, ACTIONS.exaSearch, "Exa · Search companies", { query, category: "company", type: "auto", numResults: limit });
      if (!r.ok) continue;
      const results = ((r.data as { results?: unknown[] })?.results ?? []) as { url: string; title?: string; entities?: { type: string; properties: Record<string, any> }[] }[];
      return results.flatMap((x) => {
        const domain = domainOf(x.url);
        if (!domain) return [];
        const e = x.entities?.find((en) => en.type === "company")?.properties ?? {};
        const fin = e.financials ?? {};
        return [{
          domain, url: `https://${domain}`, name: cleanName(e.name ?? x.title ?? domain),
          description: typeof e.description === "string" ? e.description.slice(0, 1200) : null,
          founded: num(e.foundedYear), headcount: num(e.workforce?.total),
          city: e.headquarters?.city ?? null, country: e.headquarters?.country ?? null,
          fundingTotal: num(fin.fundingTotal), lastRound: fin.fundingLatestRound?.name ?? null, lastRoundDate: fin.fundingLatestRound?.date ?? null,
        }];
      });
    }
    if (c.platform === "firecrawl") {
      const r = await run(ctx, c, ACTIONS.firecrawlSearch, "Firecrawl · Search the web", { query, limit: Math.min(limit, 10) });
      if (!r.ok) continue;
      const d = r.data as { data?: { web?: { url: string; title?: string; description?: string }[] } | { url: string; title?: string; description?: string }[] };
      const web = Array.isArray(d?.data) ? d.data : d?.data?.web ?? [];
      return web.flatMap((x) => {
        const domain = domainOf(x.url);
        return domain ? [{ domain, url: `https://${domain}`, name: cleanName(x.title ?? domain), description: x.description ?? null, founded: null, headcount: null, city: null, country: null, fundingTotal: null, lastRound: null, lastRoundDate: null }] : [];
      });
    }
  }
  return null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const cleanName = (n: string) => {
  const c = n.replace(/\s*\((?:[a-z0-9-]+\.)+[a-z]{2,}\)\s*$/i, "").replace(/\s+[|·–-]\s.*$/, "").replace(/:\s.*$/, "").trim() || n;
  return /^[a-z0-9-]+\.[a-z]{2,}$/i.test(c) ? c.split(".")[0]!.replace(/^./, (x) => x.toUpperCase()) : c;
};

// ---------- read a site ----------

const PAGE_HINTS = [/integrat|connect|apps|marketplace|ecosystem|partners/i, /docs|developer/i];
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export interface Vendor { name: string; domains: string[] }
/**
 * Domains that sites load for many reasons (payments, fonts, analytics, social links). Seeing one
 * proves nothing about a specific product, so they never count as proof of a provider.
 */
const SHARED = /(^|\.)(stripe\.com|stripe\.network|google\.com|googleapis\.com|gstatic\.com|googletagmanager\.com|mastercard\.com|visa\.com|amazon\.com|amazonaws\.com|cloudflare\.com|cloudfront\.net|microsoft\.com|apple\.com|facebook\.com|facebook\.net|linkedin\.com|twitter\.com|x\.com|github\.com|youtube\.com|paypal\.com|intercom\.io|hubspot\.com|segment\.com|jsdelivr\.net|unpkg\.com)$/i;
export const specificDomains = (domains: string[]) => domains.filter((d) => !SHARED.test(d));
/** A vendor's domains as one pattern, so "plaid.com" matches cdn.plaid.com but not notplaid.com. */
export const vendorPattern = (v: Vendor) => { const d = specificDomains(v.domains); return d.length ? new RegExp(`(^|[^a-z0-9-])(${d.map(escapeRe).join("|")})([^a-z0-9-]|$)`, "i") : null; };

/** The company's own LinkedIn page, from the links on its site (free: no extra call). */
export function linkedinFrom(links: string[]): string | null {
  for (const l of links) {
    const m = l.match(/^https?:\/\/([a-z]{2,3}\.)?(www\.)?linkedin\.com\/(company|school|showcase)\/([^/?#]+)/i);
    if (m) return `https://www.linkedin.com/${m[3]!.toLowerCase()}/${decodeURIComponent(m[4]!)}`;
  }
  return null;
}

/**
 * Reads up to four pages per company: the homepage and the three pages the hunt cares about most
 * (its page hints, e.g. "integrations" or "security", then integrations/partners pages, then
 * docs). Each comes back with its code, so a provider that only shows up as an embed script
 * (Plaid Link, Merge Link...) is still caught. About 2 more Firecrawl credits a company than 0.5.
 */
export async function readSite(ctx: Ctx, url: string, hints: string[] = [], vendors: Vendor[] = []): Promise<{ pages: Page[]; reader: string | null; vendor: { name: string; url: string } | null; linkedin: string | null }> {
  const hintRes = hints.length ? [new RegExp(hints.map(escapeRe).join("|"), "i"), ...PAGE_HINTS] : PAGE_HINTS;
  for (const c of appsFor(ctx, "read")) {
    if (c.platform !== "firecrawl") continue;
    const pages: Page[] = [];
    let vendor: { name: string; url: string } | null = null;
    const home = await scrape(ctx, c, url, true, vendors);
    if (!home && benched.has(`${ctx.userId}:${c.key}`)) continue;
    if (home) { pages.push(home); vendor = home.vendor ?? null; }
    // The homepage's own links usually name the integrations and careers pages; a site map costs one more request.
    let links = (home?.links ?? []).filter((l) => sameSite(l, url));
    if (links.length < 5) {
      const map = await run(ctx, c, ACTIONS.firecrawlMap, "Firecrawl · Map site", { url, limit: 200 });
      if (map.ok) links = ((map.data as { links?: ({ url: string } | string)[] })?.links ?? []).map((l) => (typeof l === "string" ? l : l.url));
    }
    const picks: string[] = [];
    for (const hint of hintRes) {
      const hit = links.filter((l) => { try { return hint.test(new URL(l).pathname) && !/blog|news|vs-|compare|legal|privacy|terms/i.test(l); } catch { return false; } }).sort((a, b) => a.length - b.length)[0];
      if (hit && !picks.includes(hit) && hit.replace(/\/$/, "") !== url.replace(/\/$/, "")) picks.push(hit);
    }
    // Privacy policies and subprocessor lists name the vendors that handle users' data (Plaid
    // requires apps to say so). Read one only when the pages so far do not answer the question.
    const privacyIn = (ls: string[]) => ls.filter((l) => { try { return sameSite(l, url) && /subprocessor|privacy/i.test(new URL(l).pathname); } catch { return false; } }).sort((a, b) => (/subprocessor/i.test(b) ? 1 : 0) - (/subprocessor/i.test(a) ? 1 : 0) || a.length - b.length)[0];
    const named = () => vendor != null || pages.some((p) => vendors.some((v) => new RegExp(`\\b${escapeRe(v.name)}\\b`, "i").test(p.markdown)));
    // Each hint group gives one page; a second page from the hunt's own hints when there is room.
    if (hints.length) {
      const re = hintRes[0]!;
      const more = links.filter((l) => { try { return re.test(new URL(l).pathname) && !/blog|news|vs-|compare|legal|privacy|terms/i.test(l); } catch { return false; } }).sort((a, b) => a.length - b.length).find((l) => !picks.includes(l) && l.replace(/\/$/, "") !== url.replace(/\/$/, ""));
      if (more && picks.length < 3) picks.splice(1, 0, more);
    }
    for (const pick of picks.slice(0, 3)) {
      const page = await scrape(ctx, c, pick, true, vendors);
      if (page) { pages.push(page); vendor = vendor ?? page.vendor ?? null; }
    }
    if (vendors.length && !named()) {
      let privacy = privacyIn([...links, ...pages.flatMap((p) => p.links)]);
      if (!privacy) {
        // Not linked from the pages read so far: ask the site map for it (one small request).
        const map = await run(ctx, c, ACTIONS.firecrawlMap, "Firecrawl · Find privacy page", { url, search: "privacy", limit: 10 });
        if (map.ok) privacy = privacyIn(((map.data as { links?: ({ url: string } | string)[] })?.links ?? []).map((l) => (typeof l === "string" ? l : l.url)));
      }
      const page = privacy ? await scrape(ctx, c, privacy, true, vendors) : null;
      if (page) { pages.push(page); vendor = vendor ?? page.vendor ?? null; }
    }
    return { pages, reader: c.platform, vendor, linkedin: linkedinFrom([...links, ...pages.flatMap((p) => p.links)]) };
  }
  return { pages: [], reader: null, vendor: null, linkedin: null };
}

/**
 * One more page from a company's own site, for a column its saved pages do not answer (pricing,
 * careers, customers...). The site's own links first; else one small site-map search. At most
 * two Firecrawl calls, and none when no link fits.
 */
export async function researchPage(ctx: Ctx, siteUrl: string, words: string[], links: string[], have: string[]): Promise<Page | null> {
  const c = appsFor(ctx, "read").find((x) => x.platform === "firecrawl");
  if (!c || !words.length) return null;
  const re = new RegExp(words.map(escapeRe).join("|"), "i");
  const norm = (u: string) => u.replace(/^https?:\/\/(www\.)?/, "").replace(/[#?].*$/, "").replace(/\/$/, "").toLowerCase();
  const fresh = (l: string) => { try { return sameSite(l, siteUrl) && !have.some((h) => norm(h) === norm(l)) && !/\/(blog|news|press)\/|\.(pdf|png|jpe?g|zip)$/i.test(l); } catch { return false; } };
  const byPath = (ls: string[]) => ls.filter((l) => fresh(l) && re.test(new URL(l).pathname)).sort((a, b) => a.length - b.length)[0];
  let url = byPath(links);
  if (!url) {
    const map = await run(ctx, c, ACTIONS.firecrawlMap, "Firecrawl · Find a page", { url: siteUrl, search: words.join(" "), limit: 20 });
    const found = map.ok ? ((map.data as { links?: ({ url: string } | string)[] })?.links ?? []).map((l) => (typeof l === "string" ? l : l.url)) : [];
    url = byPath(found) ?? found.find(fresh);
  }
  if (!url) return null;
  const page = await scrape(ctx, c, url, false);
  return page ? { url: page.url, markdown: page.markdown, links: page.links } : null;
}

const sameSite = (l: string, base: string) => { try { return new URL(l).hostname.replace(/^www\./, "") === new URL(base).hostname.replace(/^www\./, ""); } catch { return false; } };

async function scrape(ctx: Ctx, c: Connection, url: string, withHtml: boolean, vendors: Vendor[] = []): Promise<(Page & { vendor?: { name: string; url: string } | null }) | null> {
  const cached = await one<{ url: string; markdown: string; links: string[] }>("select url, markdown, links from pages where url = $1 and fetched_at > now() - interval '7 days'", [url]).catch(() => null);
  if (cached && (!withHtml || !vendors.length)) return { url: cached.url, markdown: cached.markdown, links: cached.links ?? [] };
  const r = await run(ctx, c, ACTIONS.firecrawlScrape, "Firecrawl · Read page", { url, formats: withHtml ? ["markdown", "links", "rawHtml"] : ["markdown", "links"], onlyMainContent: true, maxAge: 604800000, timeout: 60000 });
  if (!r.ok) return null;
  const d = (r.data as { data?: { markdown?: string; links?: string[]; rawHtml?: string; metadata?: { sourceURL?: string; url?: string } } })?.data;
  if (!d?.markdown) return null;
  const pageUrl = d.metadata?.url ?? d.metadata?.sourceURL ?? url;
  const hit = d.rawHtml ? vendors.find((v) => vendorPattern(v)?.test(d.rawHtml!)) : undefined;
  // LinkedIn links sit in the footer, which "main content" leaves out of the links: read them from the page's code.
  const inHtml = d.rawHtml ? (d.rawHtml.match(/https?:\/\/([a-z]{2,3}\.)?(www\.)?linkedin\.com\/(company|school|showcase)\/[^"'\s<>?#]+/gi) ?? []) : [];
  return { url: pageUrl, markdown: d.markdown, links: [...(d.links ?? []), ...inHtml.filter((l) => !(d.links ?? []).includes(l)).slice(0, 3)], vendor: hit ? { name: hit.name, url: pageUrl } : null };
}

// ---------- find people (and their emails) ----------

export async function findPeople(ctx: Ctx, domain: string, titles: string[], max: number): Promise<{ people: FoundPerson[]; source: string | null }> {
  for (const c of appsFor(ctx, "people")) {
    if (c.platform === "apollo") {
      const search = (filters: Record<string, unknown>) => run(ctx, c, ACTIONS.apolloPeople, "Apollo · People API Search", { q_organization_domains_list: [domain], per_page: 25, ...filters });
      let r = titles.length ? await search({ person_titles: titles, include_similar_titles: true }) : null;
      let found = r?.ok ? (((r.data as { people?: unknown[] })?.people ?? []) as { id: string; first_name?: string; title?: string; has_email?: boolean }[]) : [];
      if (!found.length && !benched.has(`${ctx.userId}:${c.key}`)) {
        r = await search({ person_seniorities: ["founder", "c_suite", "vp", "head", "director"] });
        found = r?.ok ? (((r.data as { people?: unknown[] })?.people ?? []) as typeof found) : [];
      }
      if (benched.has(`${ctx.userId}:${c.key}`) || !r?.ok) continue;
      const ranked = rankPeople(found.filter((p) => p.has_email !== false).map((p) => ({ firstName: p.first_name ?? null, lastName: null, title: p.title ?? null, seniority: null, department: null, linkedin: null, email: null, emailConfidence: null, emailVerified: false, source: p.id })), titles).slice(0, max);
      const people: FoundPerson[] = [];
      for (const p of ranked) {
        const m = await run(ctx, c, ACTIONS.apolloMatch, "Apollo · Enrich a Person", undefined, { id: p.source, reveal_personal_emails: "false" });
        if (!m.ok) { if (benched.has(`${ctx.userId}:${c.key}`)) break; continue; }
        const person = (m.data as { person?: Record<string, any> })?.person;
        people.push({
          firstName: person?.first_name ?? p.firstName, lastName: person?.last_name ?? null, title: person?.title ?? p.title,
          seniority: person?.seniority ?? null, department: (person?.departments ?? [])[0] ?? null, linkedin: person?.linkedin_url ?? null,
          email: person?.email ?? null, emailConfidence: null, emailVerified: person?.email_status === "verified", source: "apollo",
          orgLinkedin: typeof person?.organization?.linkedin_url === "string" ? person.organization.linkedin_url : null,
        });
      }
      if (people.length) return { people, source: "apollo" };
      continue;
    }
    if (c.platform === "hunter") {
      const r = await run(ctx, c, ACTIONS.hunterDomain, "Hunter · Domain Search", undefined, { domain, limit: "10", type: "personal", seniority: "senior,executive" });
      if (!r.ok) continue;
      const emails = ((r.data as { data?: { emails?: Record<string, any>[] } })?.data?.emails ?? []);
      const people = emails.map((e) => ({
        firstName: e.first_name ?? null, lastName: e.last_name ?? null, title: e.position ?? null, seniority: e.seniority ?? null,
        department: e.department ?? null, linkedin: e.linkedin ?? null, email: e.value ?? null, emailConfidence: num(e.confidence),
        emailVerified: e.verification?.status === "valid", source: "hunter",
      } satisfies FoundPerson));
      return { people: rankPeople(people, titles).slice(0, max), source: "hunter" };
    }
  }
  return { people: [], source: null };
}

const DEFAULT_TITLE_WORDS = ["cto", "chief technology", "founder", "ceo", "vp eng", "vp of eng", "head of eng", "engineering", "platform", "integration", "product", "director of eng"];

/** The people who own the problem first: title match, then seniority, then email confidence. */
export function rankPeople(people: FoundPerson[], titles: string[]): FoundPerson[] {
  const words = (titles.length ? titles : DEFAULT_TITLE_WORDS).map((t) => t.toLowerCase());
  const score = (p: FoundPerson) => {
    const t = (p.title ?? "").toLowerCase();
    const titleHit = words.findIndex((w) => t.includes(w));
    return (titleHit >= 0 ? 100 - titleHit : 0) + (p.seniority === "executive" ? 10 : 0) + (p.emailConfidence ?? 0) / 10;
  };
  return [...people].filter((p) => p.email || p.title).sort((a, b) => score(b) - score(a)).filter((p) => (p.title ? !/\b(intern|assistant|recruit|talent|sales|account exec|marketing|customer success|support)\b/i.test(p.title) : true));
}

// ---------- check an email ----------

export async function checkEmail(ctx: Ctx, email: string, skip?: string): Promise<{ check: Check; source: string } | null> {
  for (const c of appsFor(ctx, "check").filter((x) => x.platform !== skip)) {
    if (c.platform === "zero-bounce") {
      const r = await run(ctx, c, ACTIONS.zeroBounceValidate, "ZeroBounce · Validate email", undefined, { email });
      const d = r.data as { status?: string; sub_status?: string; error?: string } | null;
      if (!r.ok || !d?.status) {
        if (d?.error && /credits/i.test(d.error)) bench(ctx, c, "out of credits");
        continue;
      }
      const s = d.status.toLowerCase();
      const status = s === "valid" ? "valid" : s === "invalid" || s === "spamtrap" || s === "abuse" || s === "do_not_mail" ? "invalid" : s === "catch-all" ? "catch_all" : "unknown";
      return { check: { status, detail: [d.status, d.sub_status].filter(Boolean).join(" · ") }, source: "zero-bounce" };
    }
    if (c.platform === "hunter") {
      const r = await run(ctx, c, ACTIONS.hunterVerify, "Hunter · Verify email", undefined, { email });
      if (!r.ok) continue;
      const d = (r.data as { data?: { status?: string; result?: string } })?.data;
      const s = (d?.status ?? "").toLowerCase();
      const status = s === "valid" ? "valid" : s === "invalid" ? "invalid" : s === "accept_all" ? "catch_all" : "unknown";
      return { check: { status, detail: d?.status ?? null }, source: "hunter" };
    }
  }
  return null;
}

// ---------- phone numbers (Apollo, only when you ask) ----------

export type PhoneAnswer = { status: "found" | "finding" | "none" | "failed"; phone: string | null; requestId: string | null; detail: string | null };
type ApolloPhone = { sanitized_number?: string; raw_number?: string; type?: string | null; type_cd?: string | null; status?: string; status_cd?: string };
/** The best number in Apollo's list: a mobile first, then any valid one. */
const bestPhone = (list: ApolloPhone[] | undefined): string | null => {
  const ok = (list ?? []).filter((p) => (p.sanitized_number || p.raw_number) && !/invalid/i.test(p.status_cd ?? p.status ?? ""));
  const mobile = ok.find((p) => /mobile/i.test(p.type_cd ?? p.type ?? ""));
  const p = mobile ?? ok[0];
  return p ? (p.sanitized_number || p.raw_number || null) : null;
};

/**
 * Ask Apollo for a person's mobile number. Apollo charges 1 credit, plus 8 when it finds a mobile.
 * It answers later: with poll_only, Scout keeps the request id and asks again (0 credits) until the
 * number is ready, so no public webhook is needed.
 */
export async function revealPhone(ctx: Ctx, who: { email: string | null; firstName: string | null; lastName: string | null; domain: string; linkedin: string | null }): Promise<PhoneAnswer> {
  const c = ctx.conns.find((x) => x.platform === "apollo" && !benched.has(`${ctx.userId}:${x.key}`));
  if (!c) return { status: "failed", phone: null, requestId: null, detail: "Connect Apollo in One to find phone numbers." };
  const query: Record<string, string> = { reveal_phone_number: "true", poll_only: "true", reveal_personal_emails: "false" };
  if (who.email) query.email = who.email;
  if (who.linkedin) query.linkedin_url = who.linkedin;
  if (who.firstName) query.first_name = who.firstName;
  if (who.lastName) query.last_name = who.lastName;
  query.domain = who.domain;
  const r = await run(ctx, c, ACTIONS.apolloMatch, "Apollo · Find a mobile number", undefined, query);
  if (!r.ok) return { status: "failed", phone: null, requestId: null, detail: lasting(r) ?? (r.error ? String(r.error).slice(0, 200) : `Apollo answered ${r.status}`) };
  const d = (r.data ?? {}) as { person?: { phone_numbers?: ApolloPhone[] } | null; request_id_str?: string; phone_enrichment?: { status?: string } };
  const now = bestPhone(d.person?.phone_numbers);
  if (now) return { status: "found", phone: now, requestId: null, detail: null };
  if (!d.person) return { status: "none", phone: null, requestId: null, detail: "Apollo doesn't know this person." };
  const st = String(d.phone_enrichment?.status ?? "");
  if (st === "pending" && d.request_id_str) return { status: "finding", phone: null, requestId: String(d.request_id_str), detail: null };
  return { status: "none", phone: null, requestId: null, detail: st ? `Apollo: ${st.replace(/_/g, " ")}` : "Apollo has no number for this person." };
}

/** Ask again for a phone lookup Apollo is still working on (0 credits). */
export async function pollPhone(ctx: Ctx, requestId: string): Promise<PhoneAnswer> {
  const c = ctx.conns.find((x) => x.platform === "apollo");
  if (!c) return { status: "failed", phone: null, requestId, detail: "Apollo is no longer connected." };
  const r = await gate(c.platform, () => call(ctx.userId, null, c, { platform: "apollo", actionId: ACTIONS.apolloPollResult, method: "GET", path: "/api/v1/webhook_result/{{requestId}}", pathParams: { requestId }, label: "Apollo · Is the number ready?" }));
  const text = `${r.error ?? ""} ${JSON.stringify(r.data ?? "").slice(0, 600)}`;
  if (!r.ok) {
    if (/RESULT_PENDING/i.test(text) || r.status === 429) return { status: "finding", phone: null, requestId, detail: null };
    return { status: "failed", phone: null, requestId, detail: /EXPIRED/i.test(text) ? "Apollo's answer expired." : `Apollo answered ${r.status}` };
  }
  const d = (r.data ?? {}) as { webhook_status?: string; webhook_result?: { people?: { phone_numbers?: ApolloPhone[]; status?: string }[] } };
  if (d.webhook_status === "in_progress") return { status: "finding", phone: null, requestId, detail: null };
  const phone = bestPhone((d.webhook_result?.people ?? []).flatMap((p) => p.phone_numbers ?? []));
  if (phone) return { status: "found", phone, requestId, detail: null };
  if (d.webhook_status === "failed") return { status: "failed", phone: null, requestId, detail: "Apollo couldn't finish the lookup." };
  return { status: "none", phone: null, requestId, detail: "Apollo has no mobile for this person." };
}

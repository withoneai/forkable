// The sample hunt: Scout's full value with no keys and no sign-in.
//
// fixtures/sample-hunt.json is a finished hunt on real companies, as Scout found and read them on
// their own public sites on a given day (`researched`). It holds no personal contact data: no
// emails, phones or personal LinkedIn links, and no invented people, drafts or replies. The seller
// (Acme Inc) and its user are made up. It is loaded for one user only, `usr_sample`, so it never
// mixes with anyone's own leads, and it is read only: anything that would call One (Find more,
// Find people, Send, Push) answers with a `sample: true` refusal and the app shows
// "Continue with One" instead.
//
// Two ways in:
//   - /start → "See a sample hunt first": POST /api/sample/open points this browser at the sample.
//   - `pnpm start` (scripts/demo.mjs): SCOUT_DEMO=1 on a throwaway SCOUT_HOME, which opens
//     GET /api/sample/open. Demo mode never signs in and never calls One.

import type { Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import { pool, q } from "./db.js";
import { JOB_LABELS, JOBS, type Job } from "./engine/apps.js";
import { mintToken, userForToken } from "./mcp.js";
import fixture from "../../fixtures/sample-hunt.json";

/* eslint-disable @typescript-eslint/no-explicit-any */
type App = Hono<any>;

export const SAMPLE_USER = "usr_sample";
export const SAMPLE_HUNT = "hunt_sample";
/** `pnpm start`: the sample only, on a throwaway home. */
export const DEMO = process.env.SCOUT_DEMO === "1";
const SID = "scout_sid";

// ---------- the fixture's shape ----------

type Quote = { quote: string | null; url: string | null };
type FitRule = Quote & { id: string; text: string; weight: number; verdict: string };
type Company = {
  key: string; name: string; domain: string; url: string; description: string | null; founded: number | null; headcount: number | null;
  city: string | null; country: string | null; raised: number | null; lastRound: string | null; lastRoundDate: string | null; linkedin: string | null;
  status: string; sells: string | null; fit: number | null; fitBase?: number | null; fitRules?: FitRule[] | null;
  builtWith: string | null; builtWithQuote: string | null; builtWithUrl: string | null;
  rules: (Quote & { rule: string; verdict: string })[]; extras: (Quote & { id: string; label: string; value: string | null; tried?: string })[];
  why: string | null; leftOutReason: string | null; stage: string; rating: string | null; ratingWhy?: string | null;
};
/** A real person named, with their title, on their company's site or its launch or press coverage (`sourceUrl`, and the words that say so in `quote`). Never an email, phone or personal link. */
type Person = { company: string; first_name: string; last_name: string | null; title: string; seniority: string | null; department: string | null; sourceUrl: string; quote: string };
/** At most a draft written from the company's own site, to a role: never a named person's address. */
type Draft = { person: number; subject: string; body: string; evidence: { text: string; url: string; kind: string }[] };
type Fixture = {
  about: string; researched: string;
  user: { name: string; email: string; company: string };
  hunt: {
    name: string; prompt: string; countries: string[]; stages: string[]; employeesMin: number | null; employeesMax: number | null;
    mustHaves: string[]; mustLabels: string[]; niceToHaves: string[]; titles: string[]; queries: string[]; maxCompanies: number;
    provider: unknown; pageHints: string[]; columns: unknown[]; columnIdeas: unknown[]; cardFields: string[] | null; hiddenCols?: string[]; angle: string; createdAt: string;
  };
  run: { searched: number; found: number; read: number; passed: number; left_out: number; unclear: number; people: number; emails: number; checked: number; startedAt: string; finishedAt: string; fillLabel: string | null };
  companies: Company[]; people: Person[]; drafts: Draft[];
  playbook: { id: string; kind: string; text: string; weight: number | null; source: string }[];
  pitch: { name: string; site: string; oneLine: string; who: string; ask: string; problems: string[]; proof: string; tone: string[]; signature: string };
  connected: { platform: string; account: string; access?: string }[];
  calls: { platform: string; action: string; status: number; ms: number; at: string }[];
};
const sample = fixture as unknown as Fixture;

export const SAMPLE_MESSAGE = `This is the sample hunt: real companies, researched ${sample.researched}, and read only. Continue with One to run your own.`;
const id = (kind: string, key: string) => `${kind}_sample_${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;
const after = (t: Date, minutes: number) => new Date(t.getTime() + minutes * 60_000);

const TITLES: Record<string, string> = { exa: "Exa", firecrawl: "Firecrawl", apollo: "Apollo", hunter: "Hunter", "zero-bounce": "ZeroBounce", gmail: "Gmail", hubspot: "HubSpot", attio: "Attio" };

// ---------- who is looking at the sample ----------

let sampleSids: Set<string> | null = null;
async function sids(): Promise<Set<string>> {
  if (!sampleSids) sampleSids = new Set((await q<{ sid: string }>("select sid from sessions where user_id = $1", [SAMPLE_USER])).rows.map((r) => r.sid));
  return sampleSids;
}
const sidOf = (c: Context<any>): string | null => (c.get("sid") as string | undefined) ?? getCookie(c, SID) ?? null;
export async function isSampleSession(c: Context<any>): Promise<boolean> {
  const sid = sidOf(c);
  return !!sid && (await sids()).has(sid);
}
async function leave(sid: string) {
  (await sids()).delete(sid);
  await q("delete from sessions where sid = $1 and user_id = $2", [sid, SAMPLE_USER]);
}

/**
 * The sample user signs in the way the CLI does: with a Scout token, held in memory and set on each
 * of the sample browser's requests. It has no One sign-in at all, so nothing can reach One as it.
 */
let token: string | null = null;
async function sampleToken(): Promise<string> {
  if (token && (await userForToken(token)) === SAMPLE_USER) return token;
  await q("delete from cli_tokens where user_id = $1", [SAMPLE_USER]);
  token = await mintToken(SAMPLE_USER, "Scout sample");
  return token;
}

// ---------- loading the fixture ----------

let seeding: Promise<void> | null = null;
/** (Re)writes the sample user's hunt from the fixture, on the dates it was researched. One transaction. */
export function seedSample(): Promise<void> {
  seeding ??= doSeed(sample).finally(() => { seeding = null; });
  return seeding;
}

async function doSeed(f: Fixture): Promise<void> {
  const c = await pool.connect();
  const x = (text: string, params: unknown[] = []) => c.query(text, params);
  try {
    await x("begin");
    await x("select pg_advisory_xact_lock(4242001)");
    await x(`insert into users (id, name, email) values ($1,$2,$3) on conflict (id) do update set name = excluded.name, email = excluded.email`, [SAMPLE_USER, f.user.name, f.user.email]);
    for (const t of ["drafts", "threads", "chats", "hunts", "pitches", "playbook", "calls", "trash", "crm_pushes"]) await x(`delete from ${t} where user_id = $1`, [SAMPLE_USER]);

    const h = f.hunt;
    await x(`insert into hunts (id, user_id, name, prompt, countries, stages, employees_min, employees_max, must_haves, nice_to_haves, titles, leave_out, queries, max_companies,
               must_labels, provider, extract, page_hints, columns, column_ideas, angle, card_fields, created_at, hidden_cols)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'{}',$12,$13,$14,$15,'[]',$16,$17,$18,$19,$20,$21,$22)`,
      [SAMPLE_HUNT, SAMPLE_USER, h.name, h.prompt, h.countries, h.stages, h.employeesMin, h.employeesMax, h.mustHaves, h.niceToHaves, h.titles, h.queries, h.maxCompanies,
       h.mustLabels, JSON.stringify(h.provider), h.pageHints, JSON.stringify(h.columns), JSON.stringify(h.columnIdeas), h.angle, h.cardFields, new Date(h.createdAt), h.hiddenCols ?? []]);

    const r = f.run;
    const runId = id("run", "1");
    const started = new Date(r.startedAt);
    await x(`insert into runs (id, hunt_id, user_id, status, phase, searched, found, read, passed, left_out, unclear, people, emails, checked, started_at, finished_at, kind, size, fill_label)
             values ($1,$2,$3,'done','done',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'find',25,$15)`,
      [runId, SAMPLE_HUNT, SAMPLE_USER, r.searched, r.found, r.read, r.passed, r.left_out, r.unclear, r.people, r.emails, r.checked, started, new Date(r.finishedAt), r.fillLabel]);

    const withPeople = new Set(f.people.map((p) => p.company));
    for (const [i, co] of f.companies.entries()) {
      const at = new Date(started.getTime() + (i + 1) * 12_000);
      await x(`insert into companies (id, hunt_id, run_id, user_id, domain, name, url, description, founded, headcount, city, country, funding_total, last_round, last_round_date,
                 status, sells, built_with, built_with_quote, built_with_url, why, fit, fit_base, fit_rules, rules, extras, left_out_reason, people_status, stage, linkedin, rating, rating_why, rated_at, created_at, updated_at)
               values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$34)`,
        [id("co", co.key), SAMPLE_HUNT, runId, SAMPLE_USER, co.domain, co.name, co.url, co.description, co.founded, co.headcount, co.city, co.country, co.raised, co.lastRound, co.lastRoundDate,
         co.status, co.sells, co.builtWith, co.builtWithQuote, co.builtWithUrl, co.why, co.fit, co.fitBase ?? null,
         co.fitRules ? JSON.stringify(co.fitRules.map((fr) => ({ ...fr, id: id("pb", fr.id) }))) : null, JSON.stringify(co.rules), JSON.stringify(co.extras), co.leftOutReason,
         withPeople.has(co.key) ? "found" : "none", co.stage, co.linkedin, co.rating, co.ratingWhy ?? null, co.rating ? after(started, 24 * 60) : null, at]);
    }

    // No email, phone or LinkedIn: the email column stays empty and nothing can be sent to them.
    const personId: string[] = [];
    for (const [i, p] of f.people.entries()) {
      const pid = id("pe", String(i + 1));
      personId.push(pid);
      await x(`insert into people (id, company_id, hunt_id, user_id, first_name, last_name, title, seniority, department, check_status, created_at)
               values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'unchecked',$10)`,
        [pid, id("co", p.company), SAMPLE_HUNT, SAMPLE_USER, p.first_name, p.last_name, p.title, p.seniority, p.department, after(started, 5 + i * 0.1)]);
    }

    const pitchId = id("pitch", "1");
    const pt = f.pitch;
    await x(`insert into pitches (id, user_id, name, one_line, who, ask, problems, proof, tone, signature, site, sources, is_default, booking_when)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true,'first')`,
      [pitchId, SAMPLE_USER, pt.name, pt.oneLine, pt.who, pt.ask, pt.problems, pt.proof, pt.tone, pt.signature, pt.site, [`https://${pt.site}/`]]);

    for (const [i, d] of f.drafts.entries()) {
      await x(`insert into drafts (id, user_id, person_id, pitch_id, subject, body, evidence, ai_subject, ai_body, step, state, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$5,$6,'first','draft',$8)`,
        [id("draft", String(i + 1)), SAMPLE_USER, personId[d.person], pitchId, d.subject, d.body, JSON.stringify(d.evidence), after(started, 60)]);
    }

    for (const [i, it] of f.playbook.entries()) {
      await x(`insert into playbook (id, user_id, kind, text, weight, source, "on", created_at) values ($1,$2,$3,$4,$5,$6,true,$7)`,
        [id("pb", it.id), SAMPLE_USER, it.kind, it.text, it.weight, it.source, after(started, 24 * 60 + i)]);
    }

    for (const cl of f.calls) {
      await x(`insert into calls (user_id, run_id, platform, action, status, ok, ms, at) values ($1,$2,$3,$4,$5,true,$6,$7)`,
        [SAMPLE_USER, runId, cl.platform, cl.action, cl.status, cl.ms, new Date(cl.at)]);
    }
    await x("commit");
  } catch (e) {
    await x("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** What the Sources screen and the apps pill show for the sample: the made-up seller's connections, nothing asked of One. */
function sampleSources() {
  const conns = sample.connected;
  const jobs = Object.keys(JOBS) as Job[];
  const jobsOf = (p: string) => jobs.filter((j) => (JOBS[j] as readonly string[]).includes(p)).map((j) => JOB_LABELS[j]);
  return {
    asked: conns.map((x) => x.platform).map((p) => ({ platform: p, title: TITLES[p], connected: conns.some((x) => x.platform === p), jobs: jobsOf(p) })),
    apps: conns.map((x, i) => ({
      access: x.access ?? "Read only", account: x.account, key4: `sam${i}`, platform: x.platform, title: TITLES[x.platform] ?? x.platform, jobs: jobsOf(x.platform),
      calls: sample.calls.filter((cl) => cl.platform === x.platform).length, lastUsed: sample.calls.filter((cl) => cl.platform === x.platform).map((cl) => cl.at).sort().pop() ?? null, paused: null,
    })),
    jobs: jobs.map((j) => ({ job: j, label: JOB_LABELS[j], app: (JOBS[j] as readonly string[]).find((p) => conns.some((x) => x.platform === p)) ?? null, options: [...JOBS[j]].map((p) => TITLES[p] ?? p) })),
    manageUrl: "https://app.withone.ai/connections",
  };
}

// ---------- routes ----------

const refuse = (c: Context<any>) => c.json({ error: { message: SAMPLE_MESSAGE, sample: true } }, 403);
/** Writes the sample allows: asking about it (your own AI, no One call), and leaving it. */
const ALLOWED = [/^\/api\/chat$/, /^\/api\/chats(\/|$)/, /^\/api\/ai$/, /^\/api\/signout$/, /^\/api\/sample(\/|$)/];

/**
 * Mount BEFORE every other /api route (Hono runs handlers in the order they were added): it answers
 * for the sample user wherever the real route would call One or change something.
 */
export function sampleRoutes(app: App) {
  app.use("/api/*", async (c, next) => {
    const path = c.req.path;
    if (path === "/api/sample" || path.startsWith("/api/sample/")) return next();
    const inSample = await isSampleSession(c);
    if (!inSample) {
      // Demo mode has no sign-in: Continue with One explains how to run Scout for real.
      if (DEMO && (path === "/api/one/authorize" || path === "/api/one/callback")) return c.redirect("/start?demo=1", 302);
      return next();
    }
    const sid = sidOf(c)!;
    // Signing in from the sample starts a fresh person: the sample is never adopted into a real account.
    if (path === "/api/one/authorize" || path === "/api/one/callback") {
      await leave(sid);
      return DEMO ? c.redirect("/start?demo=1", 302) : next();
    }
    if (path === "/api/signout") { await leave(sid); return next(); }
    c.set("bearer", await sampleToken());
    const m = c.req.method;
    if (m === "GET") {
      if (path === "/api/sources") return c.json(sampleSources());
      if (path === "/api/mail/me") return c.json({ email: sample.user.email });
      // Opening a conversation would ask Gmail for it when the last look is over a minute old: say it was just looked at.
      const t = path.match(/^\/api\/threads\/([A-Za-z0-9_-]+)$/);
      if (t) {
        if (c.req.query("fresh") === "1") return c.redirect(path, 302);
        await q("update threads set checked_at = now() where id = $1 and user_id = $2", [t[1], SAMPLE_USER]);
      }
      return next();
    }
    // The composer opens with POST /api/drafts: give back the sample's draft, never write a new one.
    if (m === "POST" && path === "/api/drafts") {
      const b = (await c.req.raw.clone().json().catch(() => ({}))) as { personId?: string; fresh?: boolean };
      const d = b.personId && !b.fresh ? (await q("select * from drafts where person_id = $1 and user_id = $2 and state = 'draft' order by updated_at desc limit 1", [b.personId, SAMPLE_USER])).rows[0] : null;
      return d ? c.json({ draft: d, model: null }) : refuse(c);
    }
    if (ALLOWED.some((re) => re.test(path))) return next();
    return refuse(c);
  });

  /** Is this browser looking at the sample, and is this Scout the demo? */
  app.get("/api/sample", async (c) => c.json({ active: await isSampleSession(c), demo: DEMO, huntId: SAMPLE_HUNT, researched: sample.researched, about: sample.about }));

  const open = async (c: Context<any>) => {
    const sid = sidOf(c);
    if (!sid) return c.json({ error: { message: "Open Scout in your browser first." } }, 400);
    await seedSample();
    await q("insert into sessions (sid, user_id) values ($1,$2) on conflict (sid) do update set user_id = excluded.user_id, last_seen_at = now()", [sid, SAMPLE_USER]);
    (await sids()).add(sid);
    return null;
  };
  app.post("/api/sample/open", async (c) => {
    // Only Scout's own pages may switch this browser to the sample.
    const origin = c.req.header("origin");
    if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)) return c.json({ error: { message: "Not from Scout." } }, 403);
    const bad = await open(c);
    return bad ?? c.json({ ok: true, huntId: SAMPLE_HUNT });
  });
  /** `pnpm start` opens this link. Only in demo mode: elsewhere a link must not switch your browser. */
  app.get("/api/sample/open", async (c) => {
    if (!DEMO) return c.redirect("/start", 302);
    const bad = await open(c);
    return bad ?? c.redirect(`/app/companies?hunt=${SAMPLE_HUNT}`, 302);
  });
  app.post("/api/sample/leave", async (c) => {
    const sid = sidOf(c);
    if (sid) await leave(sid);
    return c.json({ ok: true });
  });
}

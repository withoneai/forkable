// Scout's own Postgres, on this computer: $SCOUT_HOME/db (~/.scout/db by default), started on demand.
// Every lead, page and call lives here and nowhere else.

import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import pg from "pg";
import { HOME, PG_PORT, VERSION } from "./config.js";
import { backup, lastVersion, markVersion } from "./backup.js";

const USER = "scout";
const DB_NAME = "scout";
/** The password every Scout up to 0.3 used. Tried only to move an older database to its own password. */
const LEGACY_PASSWORD = "scout";

/**
 * This computer's database password: made here the first time, kept in $SCOUT_HOME/pg.json with mode 0600.
 * It is only a password, never data.
 */
const pgFile = () => resolve(HOME, "pg.json");
function storedPassword(): string | null {
  try {
    const p = JSON.parse(readFileSync(pgFile(), "utf8")) as { password?: string };
    return p.password && /^[A-Za-z0-9_-]{16,}$/.test(p.password) ? p.password : null;
  } catch { return null; }
}
function savePassword(pw: string): void {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(pgFile(), JSON.stringify({ password: pw }), { mode: 0o600 });
  try { chmodSync(pgFile(), 0o600); } catch { /* best effort */ }
}
const newPassword = () => randomBytes(24).toString("base64url");

/**
 * Sign in to the embedded Postgres as Scout. A database made before 0.4 still has the old shared
 * password: Scout writes its new one to pg.json first and only then changes the role to it, so a
 * crash at any point leaves one of the two working (both are tried on every start). No data moves.
 */
async function adminClient(port: number, log: (l: string) => void): Promise<{ client: pg.Client; pw: string }> {
  const attempt = async (pw: string): Promise<pg.Client | null> => {
    const c = new pg.Client({ host: "127.0.0.1", port, user: USER, password: pw, database: "postgres" });
    try { await c.connect(); return c; } catch (e) {
      await c.end().catch(() => {});
      if ((e as { code?: string }).code === "28P01") return null; // wrong password: try the next one
      throw e;
    }
  };
  const stored = storedPassword();
  if (stored) { const c = await attempt(stored); if (c) return { client: c, pw: stored }; }
  const c = await attempt(LEGACY_PASSWORD);
  if (!c) throw new Error(`Scout could not sign in to its database in ${resolve(HOME, "db")}. Its password is kept in ${pgFile()}.`);
  const pw = stored ?? newPassword();
  savePassword(pw);
  await c.query(`alter role ${USER} with password '${pw}'`); // base64url: nothing to escape
  log(`[scout] your database now has its own password, kept in ${pgFile()}`);
  return { client: c, pw };
}

export type Db = pg.Pool;
export let pool: Db;

type EmbeddedPostgres = { initialise(): Promise<void>; start(): Promise<void>; stop(): Promise<void> };

function pidRunning(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** A Postgres already running on this data dir (left over from a previous server). */
function liveEmbedded(dataDir: string): number | null {
  const pidFile = resolve(dataDir, "postmaster.pid");
  if (!existsSync(pidFile)) return null;
  const lines = readFileSync(pidFile, "utf8").split("\n").map((l) => l.trim());
  const pid = Number(lines[0]);
  const port = Number(lines[3]);
  if (pid > 0 && pidRunning(pid)) return port > 0 ? port : PG_PORT;
  rmSync(pidFile, { force: true });
  return null;
}

/** pnpm 10 skips embedded-postgres's postinstall, which makes the dylib links. Make them here. */
function hydrateSymlinks(): void {
  try {
    const req = createRequire(import.meta.url);
    const platformReq = createRequire(req.resolve("embedded-postgres"));
    const entry = platformReq.resolve(`@embedded-postgres/${process.platform}-${process.arch}`);
    const root = resolve(dirname(entry), "..");
    const listFile = resolve(root, "native", "pg-symlinks.json");
    if (!existsSync(listFile)) return;
    for (const { source, target } of JSON.parse(readFileSync(listFile, "utf8")) as { source: string; target: string }[]) {
      const linkAbs = resolve(root, target);
      try { lstatSync(linkAbs); continue; } catch { /* missing */ }
      try { symlinkSync(relative(dirname(linkAbs), resolve(root, source)), linkAbs); } catch { /* read-only */ }
    }
  } catch { /* not an embedded install */ }
}

let embedded: EmbeddedPostgres | null = null;

export async function bootDb(log: (l: string) => void): Promise<Db> {
  const external = process.env.SCOUT_DATABASE_URL;
  if (external) {
    pool = new pg.Pool({ connectionString: external, max: 8 });
    pool.on("error", onPoolError);
  } else {
    const dataDir = resolve(HOME, "db");
    mkdirSync(dataDir, { recursive: true });
    let port = liveEmbedded(dataDir);
    if (!port) {
      hydrateSymlinks();
      const { default: Ctor } = (await import("embedded-postgres")) as unknown as { default: new (o: Record<string, unknown>) => EmbeddedPostgres };
      const fresh = !existsSync(resolve(dataDir, "PG_VERSION"));
      // A new database is made with its own password from the start. The password given here is
      // used only by initialise(); an existing database keeps its own until adminClient moves it.
      let initPw = storedPassword();
      if (fresh && !initPw) { initPw = newPassword(); savePassword(initPw); }
      embedded = new Ctor({ databaseDir: dataDir, user: USER, password: initPw ?? LEGACY_PASSWORD, port: PG_PORT, persistent: true, onLog: () => {}, onError: () => {} });
      if (fresh) {
        log(`[scout] creating your local database in ${dataDir}`);
        await embedded.initialise();
      }
      await embedded.start();
      port = PG_PORT;
    }
    const { client: admin, pw } = await adminClient(port, log);
    const has = await admin.query("select 1 from pg_database where datname = $1", [DB_NAME]);
    if (!has.rowCount) await admin.query(`create database ${DB_NAME}`);
    await admin.end();
    pool = new pg.Pool({ host: "127.0.0.1", port, user: USER, password: pw, database: DB_NAME, max: 8 });
    pool.on("error", onPoolError);
  }
  // A new version of Scout may change the tables below: keep a backup of how they were first.
  if (lastVersion() !== VERSION) {
    const has = await pool.query("select 1 from information_schema.tables where table_schema = 'public' and table_name = 'hunts'");
    if (has.rowCount) {
      const b = await backup(pool, "update");
      log(`[scout] backed up your data before this update: ${b.file}`);
    }
  }
  await pool.query(SCHEMA);
  markVersion();
  return pool;
}

let stopping = false;
/** An idle client can lose its connection (a restart, or Postgres stopping). Without a listener pg throws and the process dies. */
function onPoolError(e: Error) {
  if (!stopping) console.error("[scout] database connection lost:", e.message);
}

export async function stopDb(): Promise<void> {
  stopping = true;
  await pool?.end().catch(() => {});
  await embedded?.stop().catch(() => {});
}

export const q = <T extends pg.QueryResultRow = Record<string, unknown>>(text: string, params: unknown[] = []) => pool.query<T>(text, params);
export const one = async <T extends pg.QueryResultRow = Record<string, unknown>>(text: string, params: unknown[] = []) => (await pool.query<T>(text, params)).rows[0] ?? null;

const SCHEMA = `
create table if not exists users (
  id text primary key,
  one_user_id text,
  name text,
  email text,
  avatar_url text,
  created_at timestamptz not null default now()
);
create table if not exists sessions (
  sid text primary key,
  user_id text not null references users(id) on delete cascade,
  last_seen_at timestamptz not null default now()
);
create table if not exists connect_users (
  user_id text primary key references users(id) on delete cascade,
  reference text not null,
  connect_user_id text,
  updated_at timestamptz not null default now()
);
-- The Connect app that made the sign-in (its client id). A sign-in counts only for the app Scout runs now.
alter table connect_users add column if not exists client_id text;
-- Scout's own Connect app (token mode, default-connect.ts): each person's access and refresh token,
-- sealed with AES-256-GCM. The key is never in the database (Keychain scout.tokens, or connect-seal.key).
-- sealed is null once One ended the sign-in (ended_at, ended_reason say when and why).
create table if not exists connect_tokens (
  user_id text primary key references users(id) on delete cascade,
  sealed text,
  expires_at timestamptz,
  connect_user_id text,
  client_id text,
  ended_at timestamptz,
  ended_reason text,
  refresh_pending_at timestamptz,
  updated_at timestamptz not null default now()
);
create table if not exists hunts (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  name text not null,
  prompt text not null,
  countries text[] not null default '{}',
  stages text[] not null default '{}',
  employees_min int,
  employees_max int,
  must_haves text[] not null default '{}',
  nice_to_haves text[] not null default '{}',
  titles text[] not null default '{}',
  leave_out text[] not null default '{}',
  queries text[] not null default '{}',
  max_companies int not null default 25,
  created_at timestamptz not null default now()
);
create table if not exists runs (
  id text primary key,
  hunt_id text not null references hunts(id) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  status text not null check (status in ('running','done','failed','stopped')),
  phase text not null check (phase in ('understand','find','read','people','check','done')),
  searched int not null default 0,
  found int not null default 0,
  read int not null default 0,
  passed int not null default 0,
  left_out int not null default 0,
  unclear int not null default 0,
  people int not null default 0,
  emails int not null default 0,
  checked int not null default 0,
  note text,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create table if not exists companies (
  id text primary key,
  hunt_id text not null references hunts(id) on delete cascade,
  run_id text references runs(id) on delete set null,
  user_id text not null references users(id) on delete cascade,
  domain text not null,
  name text not null,
  url text not null,
  description text,
  founded int,
  headcount int,
  city text,
  country text,
  funding_total bigint,
  last_round text,
  last_round_date text,
  status text not null check (status in ('found','reading','judging','passed','left_out','unclear','error')),
  sells text,
  connects_tools text check (connects_tools in ('yes','no','unclear')),
  app_count int,
  apps text[] not null default '{}',
  built_with text,
  built_with_quote text,
  built_with_url text,
  agent_acts text check (agent_acts in ('yes','no','unclear')),
  hiring text,
  why text,
  fit int,
  rules jsonb not null default '[]',
  left_out_reason text,
  people_status text not null default 'none' check (people_status in ('none','finding','found','none_found','error')),
  stage text not null default 'new' check (stage in ('new','kept','with_founder','skipped')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (hunt_id, domain)
);
create table if not exists people (
  id text primary key,
  company_id text not null references companies(id) on delete cascade,
  hunt_id text not null references hunts(id) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  first_name text,
  last_name text,
  title text,
  seniority text,
  department text,
  linkedin text,
  email text,
  email_source text,
  email_confidence int,
  check_status text not null default 'unchecked' check (check_status in ('unchecked','checking','verified_twice','verified','may_bounce','invalid','unknown')),
  check_source text,
  check_detail text,
  created_at timestamptz not null default now(),
  unique (company_id, email)
);
create table if not exists pages (
  url text primary key,
  markdown text not null,
  links jsonb not null default '[]',
  fetched_at timestamptz not null default now()
);
create table if not exists calls (
  id bigserial primary key,
  user_id text not null,
  run_id text,
  platform text not null,
  action text not null,
  status int not null,
  ok boolean not null,
  ms int not null,
  note text,
  at timestamptz not null default now()
);
alter table calls add column if not exists connection_key text;
alter table runs add column if not exists wait_until timestamptz;
alter table runs add column if not exists wait_app text;
alter table hunts add column if not exists must_labels text[] not null default '{}';
alter table hunts add column if not exists provider jsonb;
alter table hunts add column if not exists extract jsonb not null default '[]';
alter table hunts add column if not exists page_hints text[] not null default '{}';
alter table companies add column if not exists extras jsonb not null default '[]';
alter table hunts add column if not exists columns jsonb;
alter table hunts add column if not exists hidden_cols text[] not null default '{}';
alter table hunts add column if not exists column_ideas jsonb;
alter table runs add column if not exists kind text not null default 'find';
alter table runs add column if not exists fill_label text;
alter table runs add column if not exists fill_total int not null default 0;
alter table runs add column if not exists filled int not null default 0;
alter table runs drop constraint if exists runs_phase_check;
alter table runs add constraint runs_phase_check check (phase in ('understand','find','read','people','check','fill','done'));
create table if not exists chats (
  id text primary key,
  hunt_id text not null references hunts(id) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists chat_messages (
  id text primary key,
  chat_id text not null references chats(id) on delete cascade,
  role text not null check (role in ('user','assistant')),
  content text not null,
  citations jsonb not null default '[]',
  steps jsonb not null default '[]',
  proposals jsonb not null default '[]',
  followups jsonb not null default '[]',
  error text,
  created_at timestamptz not null default now()
);
create index if not exists companies_hunt on companies(hunt_id, fit desc nulls last);
create index if not exists people_hunt on people(hunt_id);
create index if not exists calls_user on calls(user_id, at desc);
create table if not exists cli_tokens (
  hash text primary key,
  user_id text not null references users(id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  last_used timestamptz
);
-- 0.5: nothing is deleted at once (30 days in Recently deleted), chats say where they came from,
-- hunts keep saved views and an angle, companies keep notes and their CRM records.
alter table hunts add column if not exists deleted_at timestamptz;
alter table users add column if not exists last_reply_check timestamptz;
alter table hunts add column if not exists angle text;
alter table hunts add column if not exists views jsonb not null default '[]';
alter table hunts add column if not exists crm jsonb not null default '{}';
alter table companies add column if not exists notes text;
alter table companies add column if not exists crm jsonb not null default '{}';
alter table people add column if not exists crm jsonb not null default '{}';
alter table chats add column if not exists source text not null default 'app';
alter table chats add column if not exists deleted_at timestamptz;
alter table companies drop constraint if exists companies_stage_check;
alter table companies add constraint companies_stage_check check (stage in ('new','kept','contacted','replied','meeting','with_founder','skipped'));
alter table companies drop constraint if exists companies_status_check;
alter table companies add constraint companies_status_check check (status in ('found','reading','judging','passed','left_out','unclear','error'));
alter table runs add column if not exists cut_off boolean not null default false;
alter table runs add column if not exists companies text[];
create table if not exists trash (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  kind text not null check (kind in ('column','chat','hunt')),
  hunt_id text,
  label text not null,
  payload jsonb not null default '{}',
  deleted_at timestamptz not null default now()
);
create table if not exists pitches (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  name text not null default 'Product',
  one_line text not null default '',
  who text not null default '',
  ask text not null default '',
  problems text[] not null default '{}',
  proof text not null default '',
  tone text[] not null default '{}',
  signature text not null default '',
  site text,
  sources text[] not null default '{}',
  is_default boolean not null default false,
  updated_at timestamptz not null default now()
);
create table if not exists threads (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  hunt_id text references hunts(id) on delete set null,
  company_id text references companies(id) on delete set null,
  person_id text references people(id) on delete set null,
  to_email text not null,
  to_name text,
  subject text not null,
  gmail_thread_id text,
  status text not null default 'sent' check (status in ('sent','replied','bounced')),
  last_rfc_id text,
  last_at timestamptz not null default now(),
  last_from_me boolean not null default true,
  unread boolean not null default false,
  checked_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists thread_messages (
  id text primary key,
  thread_id text not null references threads(id) on delete cascade,
  gmail_id text,
  from_me boolean not null,
  from_name text,
  from_email text,
  to_email text,
  at timestamptz not null default now(),
  text text not null default '',
  html text,
  rfc_id text,
  unique (thread_id, gmail_id)
);
create table if not exists drafts (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  person_id text references people(id) on delete cascade,
  thread_id text references threads(id) on delete cascade,
  pitch_id text,
  subject text not null default '',
  body text not null default '',
  evidence jsonb not null default '[]',
  state text not null default 'draft' check (state in ('draft','sending','sent','failed')),
  error text,
  updated_at timestamptz not null default now()
);
create index if not exists threads_user on threads(user_id, last_at desc);
create index if not exists drafts_person on drafts(person_id);
create table if not exists crm_fields (
  user_id text not null references users(id) on delete cascade,
  platform text not null,
  object text not null,
  fields jsonb not null,
  fetched_at timestamptz not null default now(),
  primary key (user_id, platform, object)
);
create table if not exists crm_pushes (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  hunt_id text,
  platform text not null,
  companies int not null default 0,
  people int not null default 0,
  created int not null default 0,
  updated int not null default 0,
  errors jsonb not null default '[]',
  list_url text,
  at timestamptz not null default now()
);
create table if not exists cli_codes (
  code text primary key,
  user_id text not null references users(id) on delete cascade,
  challenge text not null,
  redirect text not null,
  expires timestamptz not null
);
alter table pitches add column if not exists booking_url text;
alter table pitches add column if not exists booking_when text not null default 'first';
alter table hunts add column if not exists past_queries text[] not null default '{}';
alter table runs add column if not exists size int;
alter table runs add column if not exists new_searches int not null default 0;
-- 0.6: the Playbook (what Scout learned from you), competitors, trainable fit, phones, Gmail drafts.
create table if not exists playbook (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  kind text not null check (kind in ('competitor','like','fit','style')),
  text text not null,
  domain text,
  weight int,
  source text,
  "on" boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists playbook_user on playbook(user_id, kind);
create unique index if not exists playbook_competitor on playbook(user_id, domain) where kind = 'competitor';
alter table users add column if not exists fit_min int;
alter table hunts add column if not exists find_phones boolean not null default false;
alter table hunts add column if not exists col_order text[];
alter table hunts add column if not exists card_fields text[];
alter table companies add column if not exists linkedin text;
alter table companies add column if not exists competitor boolean not null default false;
alter table companies add column if not exists competitor_was text;
alter table companies add column if not exists competitor_reason_was text;
alter table companies add column if not exists fit_base int;
alter table companies add column if not exists fit_rules jsonb;
alter table companies add column if not exists rating text check (rating in ('strong','maybe','no'));
alter table companies add column if not exists rating_why text;
alter table companies add column if not exists rated_at timestamptz;
alter table people add column if not exists phone text;
alter table people add column if not exists phone_status text check (phone_status in ('finding','found','none','failed'));
alter table people add column if not exists phone_detail text;
alter table people add column if not exists phone_request text;
alter table people add column if not exists phone_asked_at timestamptz;
alter table drafts add column if not exists ai_subject text;
alter table drafts add column if not exists ai_body text;
alter table drafts add column if not exists step text not null default 'first';
alter table drafts add column if not exists gmail_draft_id text;
alter table drafts drop constraint if exists drafts_state_check;
alter table drafts add constraint drafts_state_check check (state in ('draft','sending','sent','failed','in_gmail'));
alter table threads drop constraint if exists threads_status_check;
alter table threads add constraint threads_status_check check (status in ('sent','replied','bounced','drafted'));
`;

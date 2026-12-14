export interface Me { signedIn: boolean; user: { name: string | null; email: string | null; avatarUrl: string | null } | null; connect: { configured: boolean }; claude: boolean; claudeIssue?: string | null; ai?: { id: "claude" | "codex" | "gemini"; name: string }; mode?: string; packaged?: boolean;
  /** One ended this browser's last sign-in (revoked, or 30 days unused): one plain line for the sign-in screen. */
  signInNote?: string | null;
  /** The sample hunt (real companies from a dated hunt, read only): this browser is looking at it, whether this Scout is the keyless demo (`pnpm start`), and the day it was researched. */
  sample?: { active: boolean; demo: boolean; huntId: string; researched?: string } }
export interface Hunt {
  id: string; name: string; prompt: string; countries: string[]; stages: string[]; employees_min: number | null; employees_max: number | null;
  must_haves: string[]; nice_to_haves: string[]; titles: string[]; leave_out: string[]; queries: string[]; max_companies: number;
  must_labels: string[] | null; provider: ProviderSpec | null; extract: ExtractSpec[] | null;
  columns: Column[]; hidden_cols: string[] | null;
  created_at: string; passed: string; emails: string;
  views: SavedView[] | null; angle: string | null; crm: { hubspot?: { listId?: string }; attio?: { list?: string } } | null;
  /** Look up mobile numbers for every person this hunt finds (Apollo credits). */
  find_phones?: boolean;
  /** The table's column order, as column keys (built-in ones too). Keys not listed keep their default place. */
  col_order?: string[] | null;
  /** Column keys shown on Pipeline cards, in order. */
  card_fields?: string[] | null;
}
export interface SavedView { id: string; name: string; tab: string; sort: string; filters: Record<string, unknown>; hidden?: string[] }
export type ColumnType = "text" | "number" | "yes_no" | "list" | "select" | "multi_select" | "money" | "date" | "link" | "email" | "phone" | "rating" | "notes" | "owner";
export const MANUAL_TYPES: ColumnType[] = ["notes", "owner"];
export type KnownField = "headcount" | "founded" | "last_round" | "last_round_date";
/** A column you added: a name and one question. `known` ones come from data Scout already has. */
export interface Column { id: string; label: string; question: string; type: ColumnType; known?: KnownField; options?: string[]; manual?: boolean; fillFrom?: string | null }
export interface ColumnDraft { label: string; question: string; type: ColumnType; options?: string[] }
export const KNOWN_FIELDS: { field: KnownField; label: string }[] = [
  { field: "headcount", label: "Team size" }, { field: "founded", label: "Founded" }, { field: "last_round", label: "Last round" }, { field: "last_round_date", label: "Last round date" },
];
export interface ProviderSpec { label: string; question: string; known: { name: string; domains: string[] }[] }
export interface ExtractSpec { label: string; question: string }
export interface Extra { id?: string; label: string; value: string | null; quote: string | null; url: string | null; tried?: "pages" | "research"; by?: "you" }
export const extraFor = (extras: Extra[] | null | undefined, col: Column) => {
  const list = Array.isArray(extras) ? extras : [];
  return list.find((x) => x.id === col.id) ?? list.find((x) => !x.id && x.label?.toLowerCase() === col.label.toLowerCase());
};
export interface Rule { rule: string; verdict: "pass" | "fail" | "unclear"; quote: string | null; url: string | null }
export interface Company {
  id: string; hunt_id: string; domain: string; name: string; url: string; description: string | null; founded: number | null; headcount: number | null;
  city: string | null; country: string | null; funding_total: string | null; last_round: string | null; last_round_date: string | null; stage_name: string | null;
  status: "found" | "reading" | "judging" | "passed" | "left_out" | "unclear" | "error";
  sells: string | null; connects_tools: "yes" | "no" | "unclear" | null; app_count: number | null; apps: string[];
  built_with: string | null; built_with_quote: string | null; built_with_url: string | null; agent_acts: "yes" | "no" | "unclear" | null;
  hiring: string | null; why: string | null; fit: number | null; rules: Rule[]; left_out_reason: string | null; extras: Extra[] | null;
  people_status: "none" | "finding" | "found" | "none_found" | "error"; stage: Stage;
  people_count: string; people: { name: string; title: string | null }[] | null; created_at: string; updated_at: string;
  notes: string | null; crm: Crm | null; also: { hunt: string; huntId: string; stage: Stage; status: string }[] | null;
  thread: { status: "sent" | "replied" | "bounced" | "drafted"; at: string; threadId: string } | null;
  /** The company's LinkedIn page (from its own site's links, or Apollo). */
  linkedin: string | null;
  /** Marked as a competitor (or like one): kept out of every hunt, shown under Competitors. */
  competitor: boolean;
  /** The AI's own fit before your fit rules; fit = fit_base + the weights of your rules that hold. */
  fit_base: number | null;
  fit_rules: FitRuleResult[] | null;
  rating: "strong" | "maybe" | "no" | null; rating_why: string | null;
}
export interface FitRuleResult { id: string; text: string; weight: number; verdict: "pass" | "fail" | "unclear"; quote: string | null; url: string | null }
export type Stage = "new" | "kept" | "contacted" | "replied" | "meeting" | "with_founder" | "skipped";
export const STAGES: { key: Stage; label: string; tone: string }[] = [
  { key: "new", label: "New", tone: "gray" }, { key: "kept", label: "Kept", tone: "green" }, { key: "contacted", label: "Contacted", tone: "blue" },
  { key: "replied", label: "Replied", tone: "purple" }, { key: "meeting", label: "Meeting", tone: "amber" }, { key: "skipped", label: "Skipped", tone: "red" },
];
/** Stages older hunts may still have (a One-specific "With a founder" lane): shown on those rows, never offered. */
export const LEGACY_STAGES: { key: Stage; label: string; tone: string }[] = [{ key: "with_founder", label: "With a founder", tone: "blue" }];
export const stageLabel = (k: Stage) => [...STAGES, ...LEGACY_STAGES].find((s) => s.key === k)?.label ?? k;
export interface Crm { hubspot?: { id: string; url: string | null; at: string }; attio?: { id: string; url: string | null; at: string } }
export interface Person {
  id: string; company_id: string; first_name: string | null; last_name: string | null; title: string | null; seniority: string | null; department: string | null;
  linkedin: string | null; email: string | null; email_source: string | null; email_confidence: number | null;
  check_status: "unchecked" | "checking" | "verified_twice" | "verified" | "may_bounce" | "invalid" | "unknown"; check_source: string | null; check_detail: string | null;
  company_name?: string; company_domain?: string; company_fit?: number | null; created_at: string;
  crm?: Crm | null; thread_id?: string | null; thread_status?: "sent" | "replied" | "bounced" | "drafted" | null; thread_at?: string | null; thread_unread?: boolean | null;
  /** Mobile number: finding = Apollo is looking (answers in a few minutes); none = Apollo has none. */
  phone: string | null; phone_status: "finding" | "found" | "none" | "failed" | null; phone_detail: string | null;
}
export interface Run {
  id: string; hunt_id: string; status: "running" | "done" | "failed" | "stopped"; phase: "understand" | "find" | "read" | "people" | "check" | "fill" | "done";
  kind: "find" | "fill"; fill_label: string | null; fill_total: number; filled: number;
  searched: number; found: number; read: number; passed: number; left_out: number; unclear: number; people: number; emails: number; checked: number;
  note: string | null; error: string | null; started_at: string; finished_at: string | null; wait_until: string | null; wait_app: string | null;
  size?: number | null; new_searches?: number;
}
export interface Draft { name: string; prompt: string; countries: string[]; stages: string[]; employeesMin: number | null; employeesMax: number | null; mustHaves: string[]; mustLabels?: string[]; niceToHaves: string[]; titles: string[]; queries: string[]; provider?: ProviderSpec | null; extract?: ExtractSpec[]; pageHints?: string[] }
export interface SourceApp { platform: string; title: string; jobs: string[]; calls: number; lastUsed: string | null; paused: string | null; access: string; account: string | null; key4: string }
export interface Sources { asked: { platform: string; title: string; connected: boolean; jobs: string[] }[]; apps: SourceApp[]; jobs: { job: string; label: string; app: string | null; options: string[] }[]; manageUrl: string }
export interface CallRow { id: string; platform: string; action: string; status: number; ok: boolean; ms: number; note: string | null; at: string; run_id: string | null; connection_key: string | null }

export interface AgentsInfo { agents: { id: string; name: string; available: boolean; installed: boolean }[]; mcpUrl: string }

export interface ChatStep { id: string; label: string; state: "running" | "done" }
export interface Citation { n: number; companyId: string; name: string; domain: string }
export type Proposal = { id: string; done?: string } & (
  | { kind: "add_column"; label: string; question: string; type: ColumnType }
  | { kind: "show"; label: string; ids: string[] }
  | { kind: "sort"; by: "fit" | "raised" | "newest" | "name" }
  | { kind: "find_people" | "keep" | "skip"; ids: string[] }
  | { kind: "run_again" });
export interface ChatMessage { id: string; role: "user" | "assistant"; content: string; citations: Citation[]; steps: ChatStep[]; proposals: Proposal[]; followups: string[]; error: string | null; created_at: string }
export interface ChatSummary { id: string; title: string; updated_at: string; source?: string; hunt_id?: string; hunt?: string; last?: string | null; questions?: string }

export interface Pitch { id: string; name: string; one_line: string; who: string; ask: string; problems: string[]; proof: string; tone: string[]; signature: string; site: string | null; sources: string[]; is_default: boolean; booking_url?: string | null; booking_when?: "first" | "replies" | "never" }
export interface Draft { id: string; person_id: string | null; thread_id: string | null; pitch_id: string | null; subject: string; body: string; evidence: { text: string; url: string | null; kind: string }[]; state: "draft" | "sending" | "sent" | "failed" | "in_gmail"; error: string | null;
  /** What your AI first wrote, so Scout can see what you changed. */
  ai_subject?: string | null; ai_body?: string | null;
  step?: Step; gmail_draft_id?: string | null }
export type Step = "first" | "follow_up" | "reply";
/** A sent email of yours that got a reply: new drafts for the same step follow its shape. */
export interface ModelEmail { step: Step; subject: string; body: string; to_name: string | null; company: string | null; at: string }
/** A writing rule Scout noticed in your edit, waiting for your Remember / Just this once. */
export interface Learned { rule: string; before: string | null; after: string | null }
export interface PlaybookItem { id: string; kind: "competitor" | "like" | "fit" | "style"; text: string; domain: string | null; weight: number | null; source: string | null; on: boolean; created_at: string }
export interface Playbook { competitors: PlaybookItem[]; like: PlaybookItem[]; fit: PlaybookItem[]; style: PlaybookItem[]; fitMin: number | null;
  steps: { step: Step; sent: number; replied: number; model: ModelEmail | null }[] }
export interface FitProposal { text: string; weight: number; source: string }
export interface Thread {
  id: string; hunt_id: string | null; company_id: string | null; person_id: string | null; to_email: string; to_name: string | null; subject: string; status: "sent" | "replied" | "bounced" | "drafted";
  last_at: string; last_from_me: boolean; unread: boolean; company?: string | null; domain?: string | null; person_title?: string | null; last_text?: string | null; first_name?: string | null; last_name?: string | null;
}
export interface ThreadMessage { id: string; from_me: boolean; from_name: string | null; from_email: string | null; to_email: string | null; at: string; text: string; html: string | null }
export interface CutOff { runId: string; kind: "find" | "people" | "fill"; found: number; read: number; left: number; fillTotal: number; filled: number }
export interface DataInfo {
  home: string; bytes: number; counts: { hunts: number; companies: number; people: number; chats: number; threads: number };
  backups: { name: string; kind: string; at: string; bytes: number }[]; backupDir: string | null;
  others: { id: string; name: string | null; email: string | null; hunts: number; companies: number; people: number; chats: number; names: string[] }[];
  trash: { id: string; label: string; kind: "column" | "chat" | "hunt"; hunt: string | null; deleted_at: string }[];
  version: string; latest: string | null; update: boolean;
}
export interface PushPlan { companies: number; people: number; already: number; alreadyNames: string[]; newFields: string[]; list: string; mapping: [string, string][] }
export interface PushResult { platform: "hubspot" | "attio"; companies: { created: number; updated: number }; people: { created: number; updated: number }; listUrl: string | null; listName?: string | null; errors: string[] }

export class ApiError extends Error { constructor(public status: number, message: string, public fields?: Record<string, string>, public sample = false) { super(message); } }
/** Fired when the sample refuses an action that would run on your own apps: the Shell offers Continue with One. */
export const SAMPLE_SIGNIN_EVENT = "scout-sample-signin";
// A sample refusal already opened the prompt (SAMPLE_SIGNIN_EVENT): a caller that does not catch it
// (Find more, and others) must not also print an unhandled rejection in the console.
if (typeof window !== "undefined") {
  window.addEventListener("unhandledrejection", (e) => { if (e.reason instanceof ApiError && e.reason.sample) e.preventDefault(); });
}

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init, credentials: "include",
    headers: { ...(init?.json !== undefined ? { "content-type": "application/json" } : {}), ...(init?.headers ?? {}) },
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const sample = data?.error?.sample === true;
    if (sample) window.dispatchEvent(new Event(SAMPLE_SIGNIN_EVENT));
    throw new ApiError(res.status, data?.error?.message ?? `Request failed (${res.status})`, data?.error?.fields, sample);
  }
  return data as T;
}

export const faviconOf = (domain: string) => `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`;
export const fmtMoney = (n: string | number | null) => {
  const v = typeof n === "string" ? Number(n) : n;
  if (!v) return null;
  if (v >= 1e9) return `$${(v / 1e9).toFixed(1).replace(/\.0$/, "")}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (v >= 1e3) return `$${Math.round(v / 1e3)}K`;
  return `$${v}`;
};
export const ago = (iso: string | null) => {
  if (!iso) return "";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};
export const fmtBytes = (n: number) => n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
/** Starts a file download from a server route (the browser saves it). */
export const download = (path: string) => { const a = document.createElement("a"); a.href = `/api${path}`; a.rel = "noopener"; document.body.appendChild(a); a.click(); a.remove(); };
export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const PALETTE = ["#447D5D", "#2D5C9B", "#9A5B13", "#6A4A8A", "#2B6E6A", "#B33A2A", "#57564F", "#1F2F4A"];
export const colorFor = (s: string) => PALETTE[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % PALETTE.length]!;
export const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";

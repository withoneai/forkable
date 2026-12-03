// First run (docs/ONBOARDING.md): what a person has learned, their getting-started checklist,
// and the goals Remail proposes from their own mail. Pure: no I/O, so the server, the UI and the
// tests share one source.

/** Tips in Next, in the order a first session meets them. Each is learned by doing it, never by a click on the tip. */
export const ONBOARDING_LESSONS = ["pick", "twoKey", "liveSend", "handoff", "withRemail"] as const;
export type OnboardingLesson = (typeof ONBOARDING_LESSONS)[number];

/**
 * The getting-started checklist, in the order it is shown. "goal" is marked by the server when the person
 * sets a goal themselves (setup or Settings), never by the client, so the sample's own goals give no free
 * progress. Nothing here sends mail, and nothing needs more than one goal.
 */
export const CHECKLIST = ["next", "handoff", "goal", "ask", "brief"] as const;
export type ChecklistKey = (typeof CHECKLIST)[number];
/** The items the UI marks. */
export const ONBOARDING_ITEMS = ["next", "handoff", "ask", "brief"] as const;
/** Every stored item, the server-only "goal" included. */
type StoredItem = OnboardingItem | "goal";
export type OnboardingItem = (typeof ONBOARDING_ITEMS)[number];

/** Stored per person in `users.onboarding`. Every value is the ISO time it first happened. */
export interface OnboardingState {
  learned?: Partial<Record<OnboardingLesson, string>>;
  done?: Partial<Record<StoredItem, string>>;
  tipsOff?: string | null;
  checklistHidden?: string | null;
}

/** Items that are the same act as a lesson: doing the lesson checks the item off too. */
const ITEM_OF_LESSON: Partial<Record<OnboardingLesson, OnboardingItem>> = { pick: "next", handoff: "handoff" };

export type OnboardingChange =
  | { learned: OnboardingLesson }
  | { done: OnboardingItem }
  /** Server only: the person set a goal. `parseOnboardingChange` never returns it. */
  | { done: "goal" }
  | { tipsOff: boolean }
  | { checklistHidden: boolean };

export function isLesson(v: unknown): v is OnboardingLesson { return typeof v === "string" && (ONBOARDING_LESSONS as readonly string[]).includes(v); }
export function isItem(v: unknown): v is OnboardingItem { return typeof v === "string" && (ONBOARDING_ITEMS as readonly string[]).includes(v); }

/**
 * Reads a request body into one change, or null when it is not one of the closed shapes.
 * Mail and the model never reach this: only the person's own UI calls the route.
 */
export function parseOnboardingChange(body: unknown): OnboardingChange | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const keys = Object.keys(b);
  if (keys.length !== 1) return null;
  if ("learned" in b) return isLesson(b.learned) ? { learned: b.learned } : null;
  if ("done" in b) return isItem(b.done) ? { done: b.done } : null;
  if ("tipsOff" in b) return typeof b.tipsOff === "boolean" ? { tipsOff: b.tipsOff } : null;
  if ("checklistHidden" in b) return typeof b.checklistHidden === "boolean" ? { checklistHidden: b.checklistHidden } : null;
  return null;
}

/** Applies one change. A mark is written once: the first time wins, so a replayed request changes nothing. */
export function applyOnboardingChange(state: OnboardingState | null | undefined, change: OnboardingChange, now = new Date()): OnboardingState {
  const at = now.toISOString();
  const s: OnboardingState = { learned: { ...(state?.learned ?? {}) }, done: { ...(state?.done ?? {}) }, tipsOff: state?.tipsOff ?? null, checklistHidden: state?.checklistHidden ?? null };
  if ("learned" in change) {
    s.learned![change.learned] ??= at;
    const item = ITEM_OF_LESSON[change.learned];
    if (item) s.done![item] ??= at;
  } else if ("done" in change) {
    s.done![change.done] ??= at;
  } else if ("tipsOff" in change) {
    s.tipsOff = change.tipsOff ? (s.tipsOff ?? at) : null;
  } else if ("checklistHidden" in change) {
    s.checklistHidden = change.checklistHidden ? (s.checklistHidden ?? at) : null;
  }
  return s;
}

export interface OnboardingView {
  learned: OnboardingLesson[];
  /** Learned on the sample only, so the first real send shows the send tip once more. */
  twoKeyOnSampleOnly: boolean;
  tipsOff: boolean;
  checklist: { items: { key: ChecklistKey; done: boolean }[]; done: number; total: number; hidden: boolean; complete: boolean };
}

/** What the UI reads, from the stored state. */
export function onboardingView(state: OnboardingState | null | undefined): OnboardingView {
  const learned = ONBOARDING_LESSONS.filter((k) => !!state?.learned?.[k]);
  const items = CHECKLIST.map((key) => ({ key, done: !!state?.done?.[key] }));
  const done = items.filter((i) => i.done).length;
  return {
    learned,
    twoKeyOnSampleOnly: learned.includes("twoKey") && !learned.includes("liveSend"),
    tipsOff: !!state?.tipsOff,
    checklist: { items, done, total: items.length, hidden: !!state?.checklistHidden, complete: done === items.length },
  };
}

// ---- Tips in Next --------------------------------------------------------------------------

/** What the card on screen offers, in the shape the tip rule needs. */
export interface TipCard {
  /** The option Remail picks is a send (it arms first). */
  pickIsSend: boolean;
  /** A send is armed right now and waits for the second key. */
  armedSend: boolean;
  /** The card has a "Hand off to Remail" option. */
  canHandOff: boolean;
  /** The mailbox is a real account, not the sample. */
  live: boolean;
  /** Cards answered in this Next session. */
  handled: number;
}

export type Tip = "armed" | "armedLive" | "pickSend" | "pick" | "handoff";

/**
 * The one tip to show on this card, or null. First match wins, so a person never sees two. The send
 * tips come first because an armed send is the moment it matters most. docs/ONBOARDING.md, section 3.
 */
export function tipFor(card: TipCard | null, view: Pick<OnboardingView, "learned" | "twoKeyOnSampleOnly" | "tipsOff">): Tip | null {
  if (!card || view.tipsOff) return null;
  const has = (k: OnboardingLesson) => view.learned.includes(k);
  if (card.armedSend && !has("twoKey")) return "armed";
  if (card.armedSend && card.live && view.twoKeyOnSampleOnly) return "armedLive";
  if (card.pickIsSend && !has("twoKey")) return "pickSend";
  if (!has("pick")) return "pick";
  if (!has("handoff") && card.canHandOff && card.handled >= 2) return "handoff";
  return null;
}

// ---- Goals proposed from the person's own mail -----------------------------------------------

export interface ProposedGoal {
  title: string;
  detail: string;
  /** Why it is offered, in words: "Found in 11 synced emails". */
  why: string;
  /** How many threads matched. */
  matches: number;
}

/**
 * Topics a person's mail can show. Word lists are matched whole-word, case-insensitive, over
 * subjects and snippets. A topic needs MIN_MATCHES threads to be offered.
 */
const TOPICS: { title: string; detail: string; words: string[] }[] = [
  { title: "Close the round", detail: "Investors, term sheets, data room questions, intros to funds. Not vendors selling to startups.", words: ["investor", "investors", "term sheet", "seed", "series a", "round", "data room", "cap table", "safe", "valuation", "fundraise", "fundraising", "lead investor", "pro rata", "board deck"] },
  { title: "Hire", detail: "Candidates, recruiters, offers, references, interview scheduling.", words: ["candidate", "candidates", "interview", "onsite", "offer letter", "hiring", "recruiter", "references", "reference check", "hire", "finalist", "finalists"] },
  { title: "Customers and pilots", detail: "Companies piloting the product, renewals, pricing questions, procurement, security reviews.", words: ["pilot", "renewal", "procurement", "security review", "customer", "customers", "pricing", "proposal", "contract renewal", "design partner", "design partners", "onboarding call"] },
  { title: "Ship the launch", detail: "Launch date, press, the website, anything blocking the release.", words: ["launch", "release", "press", "announcement", "embargo", "launch post", "go live", "go-live"] },
  { title: "Contracts and legal", detail: "Agreements to review or sign, redlines, counsel, compliance deadlines.", words: ["redline", "redlines", "nda", "msa", "agreement", "counsel", "legal", "lease", "terms", "docusign", "signature"] },
  { title: "Travel and events", detail: "Flights, hotels, offsites, conferences, speaking slots.", words: ["flight", "hotel", "itinerary", "offsite", "conference", "booking", "speaking", "venue"] },
];

const MIN_MATCHES = 3;
const MAX_OFFERED = 4;

function wordRe(w: string): RegExp {
  const esc = w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, "i");
}
const COMPILED = TOPICS.map((t) => ({ ...t, res: t.words.map(wordRe) }));

/**
 * Up to four goals for this person, from the mail synced so far: topics their mail shows, most
 * matches first, at least three threads each. Code only, so it is instant, says why, and is the same
 * on the sample as on a real account. Goals that fit everyone are not offered: the Needs reply lane
 * and the money guard already do that work (docs/ONBOARDING.md).
 */
export function proposeGoals(threads: { subject: string; snippet?: string | null }[]): ProposedGoal[] {
  const found: ProposedGoal[] = [];
  for (const t of COMPILED) {
    let n = 0;
    for (const th of threads) {
      const text = `${th.subject} ${th.snippet ?? ""}`;
      if (t.res.some((re) => re.test(text))) n++;
    }
    if (n >= MIN_MATCHES) found.push({ title: t.title, detail: t.detail, why: `Found in ${n} synced emails`, matches: n });
  }
  found.sort((a, b) => b.matches - a.matches);
  return found.slice(0, MAX_OFFERED);
}

// ---- VIPs proposed from sent mail ------------------------------------------------------------

/** Addresses that are never a person to put on top: lists, robots and shared inboxes. */
const NOT_A_PERSON = /(^|[._+-])(no-?reply|do-?not-?reply|notifications?|alerts?|team|info|support|hello|help|billing|admin|newsletter|news|updates|calendar-notification|mailer-daemon|postmaster)([._+-]|@)/i;
const LIST_HOSTS = /@(googlegroups\.com|groups\.|lists\.|.*\.mailchimp|.*\.sendgrid|.*\.hubspot)/i;

/** How many proposed VIPs start ticked. */
export const VIPS_TICKED = 3;
/** How many proposed VIPs are shown. */
export const VIPS_SHOWN = 8;

/**
 * Who to offer as VIPs, from `sentTo` (the people written to most): never the person's own
 * addresses, never a list or a robot. At most eight, most written-to first.
 */
export function proposeVips<T extends { email: string; sentCount: number }>(sent: T[], own: (string | null | undefined)[]): T[] {
  const mine = new Set(own.filter((e): e is string => !!e).map((e) => e.toLowerCase()));
  return sent
    .filter((v) => !mine.has(v.email.toLowerCase()) && !NOT_A_PERSON.test(v.email) && !LIST_HOSTS.test(v.email))
    .sort((a, b) => b.sentCount - a.sentCount)
    .slice(0, VIPS_SHOWN);
}

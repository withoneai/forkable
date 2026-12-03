import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { DecideInput, Policy, PolicyLayer } from "./contract.js";
import { screenOf } from "./jev.js";
import { DEFAULT_THRESHOLDS, type Decision, type Kind, type Lane, LANES, type Thresholds, type VipTier } from "./types.js";

// INBOX.md is the policy. This file compiles its bullets into rules and runs
// them: first matching lane wins, the priority formula adds up, the Check
// badge shows when the deciding judgment is shaky. Jev never reads INBOX.md;
// it answers questions, this file decides what the answers mean. An unknown
// bullet is an error with its line number, never a silent default.

// ---- compiled shape ------------------------------------------------------------

type Cond =
  | { kind: "firstTime" }
  | { kind: "notVip" }
  | { kind: "notTeam" }
  | { kind: "team" }
  | { kind: "notScreened" }
  | { kind: "screenedOut"; not: boolean }
  | { kind: "senderVip" }
  | { kind: "vipOnThread" }
  | { kind: "goal"; threshold: number | null }
  | { kind: "needsReply"; threshold: number | null }
  | { kind: "ballMe" }
  | { kind: "meSentLast" }
  | { kind: "isKind"; value: Kind; not: boolean }
  | { kind: "always" };

interface LaneRule { lane: Lane; rule: string; groups: Cond[][]; line: number }

export interface CompiledPolicy extends Policy {
  me: string | null;
  laneRules: LaneRule[];
  screening: { quarantine: number | null; strip: number | null; screenedOutNeverJudged: boolean };
  priority: { goalMultiplier: number; tier: Record<VipTier, number>; urgency: [number, number, number, number]; needsReply: number; meetingSoon: number; kind: Partial<Record<Kind, number>> };
  check: { threshold: number | null; keepLane: boolean; moneyBand: boolean };
  drafts: { whenNeedsReply: boolean; respectNeverDraft: boolean; neverSend: boolean };
  followUp: { days: number; businessDays: boolean; vipCanOverride: boolean };
  /**
   * Money, a signature or a legal deadline. `neverFile` is a hard rule in code
   * whether or not INBOX.md repeats it; the floor, the boost and the penalty
   * exemption come from the file.
   */
  money: { neverFile: true; floor: number | null; boost: number; ignoreKindPenalty: boolean; coldPitchFloor: boolean; paidReceiptFloor: boolean; alwaysInBrief: boolean };
  /**
   * What Remail may file for you. Each rule is on only when its bullet is in
   * INBOX.md, so deleting a bullet turns that rule off. The guards are not
   * here: they always win, in code (see `fileReason`).
   */
  filing: {
    /** Kind confidence at which any cold pitch is filed (not from a VIP or the team). */
    coldPitch: number | null;
    /** Kind confidence at which a cold pitch from someone never written to or met is filed. */
    coldPitchUnknown: number | null;
    automated: boolean;
    closedThanks: boolean;
    resolvedFyi: boolean;
    inviteOnCalendar: boolean;
  };
  /** Thresholds INBOX.md states; settings can still override them. */
  thresholds: Partial<Thresholds>;
}

const KIND_WORDS: [RegExp, Kind][] = [
  [/\bcold[- ]pitch(es)?\b/, "cold_pitch"],
  [/\bnewsletters?\b/, "newsletter"],
  [/\breceipts?\b/, "receipt"],
  [/\bnotifications?\b/, "notification"],
  [/\bcalendar( invites?| invitations?)?\b/, "calendar"],
  [/\b(a )?person\b/, "person"],
];

const num = (s: string): number | null => {
  const m = s.match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
};
const nums = (s: string): number[] => (s.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

function fail(line: number, text: string): never {
  throw new Error(`INBOX.md line ${line}: cannot read "${text}"`);
}

function clean(s: string): string {
  return s
    .replace(/\([^)]*\)/g, " ")
    .replace(/[.!]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// ---- lane conditions -------------------------------------------------------------

function parseClause(raw: string, line: number, original: string): Cond | { modifier: number } {
  const c = raw.replace(/^(and|or)\s+/, "").trim();
  if (!c) return fail(line, original);
  let m: RegExpMatchArray | null;
  if ((m = c.match(/^(?:with )?(?:a )?probability (?:of )?at least ([\d.]+)$/)) || (m = c.match(/^at least ([\d.]+)$/))) return { modifier: Number(m[1]) };
  if (/^(a )?first[- ]time sender$/.test(c)) return { kind: "firstTime" };
  if (/^not (a )?vip$/.test(c) || /^(the )?sender is not a vip$/.test(c)) return { kind: "notVip" };
  if (/^not on my team$/.test(c) || /^(the )?sender is not on my team$/.test(c)) return { kind: "notTeam" };
  if (/^on my team$/.test(c) || /^(the )?sender is on my team$/.test(c)) return { kind: "team" };
  if (/^not screened( yet)?$/.test(c) || /^not (yet )?(let in or )?screened( out)?( yet)?$/.test(c)) return { kind: "notScreened" };
  if (/^(the )?sender is screened out$/.test(c) || /^screened out$/.test(c)) return { kind: "screenedOut", not: false };
  if (/^(the )?sender is not screened out$/.test(c) || /^not screened out$/.test(c)) return { kind: "screenedOut", not: true };
  if (/^(the )?sender is a vip$/.test(c) || /^(a )?vip$/.test(c) || /^from a vip$/.test(c)) return { kind: "senderVip" };
  if (/^a vip is on the thread$/.test(c) || /^a vip is in the thread$/.test(c) || /^any vip on the thread$/.test(c)) return { kind: "vipOnThread" };
  if ((m = c.match(/^(?:moves a goal|goal probability|goal match|matches a goal)(?: (?:of )?at least ([\d.]+))?$/))) return { kind: "goal", threshold: m[1] ? Number(m[1]) : null };
  if ((m = c.match(/^needs a reply(?: from me)?(?:,? probability (?:of )?at least ([\d.]+))?$/))) return { kind: "needsReply", threshold: m[1] ? Number(m[1]) : null };
  if (/^the ball is with me$/.test(c) || /^my move$/.test(c) || /^ball with me$/.test(c)) return { kind: "ballMe" };
  if (/^i wrote last$/.test(c) || /^me sent last$/.test(c)) return { kind: "meSentLast" };
  if (/^everything else$/.test(c) || /^anything else$/.test(c) || /^the rest$/.test(c) || /^otherwise$/.test(c)) return { kind: "always" };
  const not = /^not (a |an )?/.test(c);
  const kindText = c.replace(/^not (a |an )?/, "").replace(/^(a |an )/, "").replace(/^(it is |kind is |kind )/, "");
  for (const [re, value] of KIND_WORDS) {
    if (re.test(kindText) && kindText.split(" ").length <= 3) return { kind: "isKind", value, not };
  }
  return fail(line, original);
}

function parseLaneConditions(text: string, line: number, original: string): Cond[][] {
  const groups: Cond[][] = [[]];
  const re = /\s*,\s*(or\s+|and\s+)?|\s+(or|and)\s+/g;
  let last = 0;
  let orBefore = false;
  let m: RegExpExecArray | null;
  const push = (clause: string, or: boolean) => {
    const t = clause.trim();
    if (!t) return;
    if (or) groups.push([]);
    const parsed = parseClause(t, line, original);
    const group = groups[groups.length - 1]!;
    if ("modifier" in parsed) {
      const prev = group[group.length - 1] ?? groups[groups.length - 2]?.slice(-1)[0];
      if (!prev || (prev.kind !== "goal" && prev.kind !== "needsReply")) return fail(line, original);
      prev.threshold = parsed.modifier;
      return;
    }
    group.push(parsed);
  };
  while ((m = re.exec(text))) {
    push(text.slice(last, m.index), orBefore);
    orBefore = /or/.test(m[1] ?? m[2] ?? "");
    last = m.index + m[0].length;
  }
  push(text.slice(last), orBefore);
  // "a calendar invitation, a receipt, a newsletter or a notification": kinds are
  // mutually exclusive, so a comma list of kinds can only mean "any of these".
  const normalized: Cond[][] = [];
  for (const g of groups.filter((x) => x.length > 0)) {
    const allKinds = g.length > 1 && g.every((c) => c.kind === "isKind" && !c.not);
    if (allKinds) for (const c of g) normalized.push([c]);
    else normalized.push(g);
  }
  return normalized;
}

// ---- compile ---------------------------------------------------------------------

/** The "never file ..." bullets INBOX.md may state. Each one is enforced in `fileReason`, whether or not it is written down. */
const FILING_GUARDS: RegExp[] = [
  /money|signature|legal deadline/,
  /pinned/,
  /check row|check badge/,
  /ball is with me|reply is owed|i owe/,
  /my team|teammate/,
  /quarantined|stripped/,
  /they owe the next move|waiting on them/,
  /invitation i have not answered|unanswered invitation/,
  /urgent|today or sooner/,
  /i moved|i kept open|kept open|undid/,
  /sender i told|sender i asked/,
];

type Section = "lanes" | "screening" | "priority" | "check" | "drafts" | "followups" | "counts" | "money" | "filing" | "me" | "other";

function sectionOf(heading: string): Section {
  const h = heading.toLowerCase();
  if (h.startsWith("lanes")) return "lanes";
  if (h.startsWith("screening")) return "screening";
  if (h.startsWith("priority")) return "priority";
  if (h.includes("check")) return "check";
  if (h.startsWith("drafts")) return "drafts";
  if (h.startsWith("follow")) return "followups";
  if (h.startsWith("who i am")) return "me";
  if (h.startsWith("what counts")) return "counts";
  if (h.startsWith("money")) return "money";
  if (h.startsWith("filing") || h.startsWith("auto-filing") || h.startsWith("auto filing")) return "filing";
  return "other";
}

const tierWords: [RegExp, VipTier][] = [
  [/inner( circle)?/, "inner"],
  [/key( account)?/, "key"],
  [/team/, "team"],
];

export function compileInbox(markdown: string): CompiledPolicy {
  const policy: CompiledPolicy = {
    lanes: [],
    source: markdown,
    me: null,
    laneRules: [],
    screening: { quarantine: null, strip: null, screenedOutNeverJudged: false },
    priority: { goalMultiplier: 5, tier: { inner: 0, key: 0, team: 0 }, urgency: [0, 0, 0, 0], needsReply: 0, meetingSoon: 0, kind: {} },
    check: { threshold: null, keepLane: true, moneyBand: false },
    drafts: { whenNeedsReply: false, respectNeverDraft: true, neverSend: true },
    followUp: { days: 3, businessDays: false, vipCanOverride: true },
    money: { neverFile: true, floor: null, boost: 0, ignoreKindPenalty: false, coldPitchFloor: true, paidReceiptFloor: true, alwaysInBrief: false },
    filing: { coldPitch: null, coldPitchUnknown: null, automated: false, closedThanks: false, resolvedFyi: false, inviteOnCalendar: false },
    thresholds: {},
  };
  const lines = markdown.split(/\r?\n/);
  let section: Section = "other";
  const meLines: string[] = [];
  lines.forEach((rawLine, i) => {
    const n = i + 1;
    const line = rawLine.trimEnd();
    const h = line.match(/^##\s+(.*)$/);
    if (h) {
      section = sectionOf(h[1]!.trim());
      return;
    }
    if (section === "me") {
      if (line.trim() && !line.startsWith("#")) meLines.push(line.trim());
      return;
    }
    const b = line.match(/^\s*[-*]\s+(.*)$/);
    if (!b) return;
    const text = b[1]!.trim();
    const c = clean(text);
    switch (section) {
      case "lanes": {
        const m = text.match(/^([a-z]+)\s*:\s*(.+)$/i);
        const lane = m?.[1]?.toLowerCase() as Lane | undefined;
        if (!m || !lane || !(LANES as readonly string[]).includes(lane)) return fail(n, text);
        const rule = m[2]!.trim();
        const groups = parseLaneConditions(clean(rule), n, text);
        policy.laneRules.push({ lane, rule, groups, line: n });
        policy.lanes.push({ lane, rule });
        for (const g of groups) for (const cond of g) {
          if (cond.kind === "goal" && cond.threshold !== null) policy.thresholds.goal = cond.threshold;
          if (cond.kind === "needsReply" && cond.threshold !== null) policy.thresholds.needsReply = cond.threshold;
        }
        return;
      }
      case "screening": {
        const v = num(c);
        if (/^quarantine\b/.test(c) && v !== null) {
          policy.screening.quarantine = v;
          policy.thresholds.quarantine = v;
          return;
        }
        if (/^strip\b/.test(c) && v !== null) {
          policy.screening.strip = v;
          policy.thresholds.strip = v;
          return;
        }
        if (/screened[- ]out sender/.test(c) && /never judged/.test(c)) {
          policy.screening.screenedOutNeverJudged = true;
          return;
        }
        return fail(n, text);
      }
      case "priority": {
        if (/^goal weight/.test(c)) {
          const all = nums(c);
          const mult = all.length ? all[all.length - 1]! : null;
          if (mult === null) return fail(n, text);
          policy.priority.goalMultiplier = mult;
          return;
        }
        if (/^vip tier/.test(c)) {
          let any = false;
          for (const [re, tier] of tierWords) {
            const m = c.match(new RegExp(`${re.source}\\s+(\\d+(?:\\.\\d+)?)`));
            if (m) {
              policy.priority.tier[tier] = Number(m[m.length - 1]);
              any = true;
            }
          }
          if (!any) return fail(n, text);
          return;
        }
        if (/^urgency/.test(c)) {
          const pick = (re: RegExp) => {
            const m = c.match(new RegExp(`${re.source}\\s+(\\d+(?:\\.\\d+)?)`));
            return m ? Number(m[m.length - 1]) : null;
          };
          const hour = pick(/within the hour/);
          const today = pick(/today/);
          const week = pick(/this week/);
          if (hour === null && today === null && week === null) return fail(n, text);
          policy.priority.urgency = [0, week ?? 0, today ?? 0, hour ?? 0];
          return;
        }
        if (/meeting with them/.test(c)) {
          const v = num(c.replace(/\b48 hours\b|\bnext \d+ hours\b/, ""));
          if (v === null) return fail(n, text);
          policy.priority.meetingSoon = v;
          return;
        }
        if (/^needs a reply/.test(c)) {
          const v = num(c);
          if (v === null) return fail(n, text);
          policy.priority.needsReply = /loses|minus|subtracts/.test(c) ? -v : v;
          return;
        }
        {
          const v = num(c);
          const sign = /loses|minus|subtracts/.test(c) ? -1 : /adds|plus|gains/.test(c) ? 1 : 0;
          if (v === null || sign === 0) return fail(n, text);
          let any = false;
          for (const [re, kind] of KIND_WORDS) {
            if (re.test(c)) {
              policy.priority.kind[kind] = sign * v;
              any = true;
            }
          }
          if (!any) return fail(n, text);
          return;
        }
      }
      case "check": {
        if (/money or a signature sits within/.test(c)) {
          policy.check.moneyBand = true;
          return;
        }
        if (/within [\d.]+ of its (line|threshold)/.test(c)) {
          const v = num(c);
          if (v === null) return fail(n, text);
          policy.thresholds.checkBand = v;
          return;
        }
        if (/^show it when/.test(c) || /below [\d.]+ confidence/.test(c)) {
          const v = num(c);
          if (v === null) return fail(n, text);
          policy.check.threshold = v;
          policy.thresholds.check = v;
          return;
        }
        if (/never file silently/.test(c) || /keeps its lane/.test(c)) {
          policy.check.keepLane = true;
          return;
        }
        // Stated for the reader; it holds in code whether or not it is written down, like the filing guards.
        if (/thread i moved/.test(c)) return;
        return fail(n, text);
      }
      case "drafts": {
        if (/^write a draft when a reply is needed/.test(c)) {
          policy.drafts.whenNeedsReply = true;
          return;
        }
        if (/^never write a draft for a vip/.test(c)) {
          policy.drafts.respectNeverDraft = true;
          return;
        }
        if (/^never send\b/.test(c)) {
          policy.drafts.neverSend = true;
          return;
        }
        return fail(n, text);
      }
      case "followups": {
        if (/^when i wrote last/.test(c)) {
          const v = num(c);
          if (v === null) return fail(n, text);
          policy.followUp.days = v;
          policy.followUp.businessDays = /business days?/.test(c);
          return;
        }
        if (/^a vip rule can (shorten|lengthen|change|override)/.test(c)) {
          policy.followUp.vipCanOverride = true;
          return;
        }
        return fail(n, text);
      }
      case "counts": {
        // "automated: probability at least 0.5", "money or a signature: probability at least 0.5"
        const v = num(c.replace(/^[^:]*:/, ""));
        if (v === null || v < 0 || v > 1) return fail(n, text);
        if (/^automated\b/.test(c)) {
          policy.thresholds.automated = v;
          return;
        }
        if (/^money\b/.test(c) || /^(a )?signature\b/.test(c)) {
          policy.thresholds.moneyOrSignature = v;
          return;
        }
        if (/^(a )?promise\b/.test(c) || /^(a )?commitment\b/.test(c)) {
          policy.thresholds.commitment = v;
          return;
        }
        return fail(n, text);
      }
      case "money": {
        if (/^never file/.test(c)) return; // always true: the guard lives in code and cannot be switched off here
        if (/priority is never below|priority floor|never ranks below/.test(c)) {
          const v = num(c);
          if (v === null) return fail(n, text);
          policy.money.floor = v;
          return;
        }
        if (/^it adds\b|^adds\b/.test(c)) {
          const v = num(c);
          if (v === null) return fail(n, text);
          policy.money.boost = v;
          return;
        }
        if (/ignores? the .*penalty/.test(c)) {
          policy.money.ignoreKindPenalty = true;
          return;
        }
        if (/cold pitch gets no floor/.test(c)) {
          policy.money.coldPitchFloor = false;
          return;
        }
        if (/paid receipt gets no floor/.test(c)) {
          policy.money.paidReceiptFloor = false;
          return;
        }
        if (/always in the brief/.test(c)) {
          policy.money.alwaysInBrief = true;
          return;
        }
        return fail(n, text);
      }
      case "filing": {
        // The guards. They always win and live in code; INBOX.md states them so the file tells the whole truth.
        if (/^never file\b/.test(c)) {
          if (FILING_GUARDS.some((re) => re.test(c))) return;
          return fail(n, text);
        }
        if (!/^file\b/.test(c)) return fail(n, text);
        if (/cold pitch/.test(c)) {
          const v = num(c);
          if (v === null || v < 0 || v > 1) return fail(n, text);
          if (/never wrote to|never met|stranger|unknown sender/.test(c)) policy.filing.coldPitchUnknown = v;
          else policy.filing.coldPitch = v;
          return;
        }
        if (/automated mail/.test(c)) {
          policy.filing.automated = true;
          return;
        }
        if (/thank you|thanks/.test(c)) {
          policy.filing.closedThanks = true;
          return;
        }
        if (/resolved/.test(c)) {
          policy.filing.resolvedFyi = true;
          return;
        }
        if (/calendar invitation/.test(c)) {
          policy.filing.inviteOnCalendar = true;
          return;
        }
        return fail(n, text);
      }
      default:
        return;
    }
  });
  policy.me = meLines.length ? meLines.join(" ").split(/\.\s/)[0]!.replace(/\.$/, "") : null;
  if (policy.laneRules.length === 0) throw new Error("INBOX.md: no lanes found under \"## Lanes\"");
  return policy;
}

// ---- decide --------------------------------------------------------------------

const cache = new Map<string, { mtime: number; policy: CompiledPolicy }>();

export function loadPolicy(root: string): CompiledPolicy {
  const file = path.join(root, "INBOX.md");
  const mtime = statSync(file).mtimeMs;
  const hit = cache.get(file);
  if (hit && hit.mtime === mtime) return hit.policy;
  const policy = compileInbox(readFileSync(file, "utf8"));
  cache.set(file, { mtime, policy });
  return policy;
}

function compiled(policy: Policy): CompiledPolicy {
  if ("laneRules" in policy && Array.isArray((policy as CompiledPolicy).laneRules)) return policy as CompiledPolicy;
  return compileInbox(policy.source);
}

/** Settings win when the user changed them; else what INBOX.md says; else the defaults. */
export function effectiveThresholds(policy: CompiledPolicy, input: Thresholds): Thresholds {
  const out = { ...DEFAULT_THRESHOLDS };
  for (const k of Object.keys(out) as (keyof Thresholds)[]) {
    const fromInbox = policy.thresholds[k];
    if (input[k] !== DEFAULT_THRESHOLDS[k]) out[k] = input[k];
    else if (typeof fromInbox === "number") out[k] = fromInbox;
  }
  return out;
}

const noulConfidence = (p: number) => Math.min(1, Math.abs(p - 0.5) * 2);
const pct = (p: number) => `${Math.round(p * 100)}%`;

/** Cold pitch probability that counts when code already knows the sender is a stranger. */
const COLD_PITCH_UNKNOWN = 0.35;

/**
 * A stranger who opens a thread with something that reads like a pitch is a
 * cold pitch, even when Jev's top choice is "person": code knows they never
 * wrote to them or met them, so a weaker signal is enough. No reply owed, no draft.
 */
function isColdOutreach(input: DecideInput): boolean {
  const a = input.answers;
  return Boolean(
    a && input.facts.firstTimeSender && !input.facts.isReply &&
      (a.kind.choice === "cold_pitch" || (a.kind.probabilities.cold_pitch ?? 0) >= COLD_PITCH_UNKNOWN),
  );
}

/**
 * Judgments that sit close to the line they were measured against. A 0.62
 * "needs a reply" against a 0.6 line files the same as a 0.98 one, so these
 * get the Check badge with the reason in words. Only the lines that moved the
 * thread count: needs-reply, the goal, and an injection signal just under
 * quarantine.
 *
 * `laneConfirmed`: the user moved the thread to its lane by hand. That move
 * is their own answer to what Check asks ("is this where it belongs, and
 * may Remail act on it?"), and a moved thread is never filed, so the reasons
 * that rest on the lane, a reply or a filing are not raised again: only the
 * injection signal is, since no move says anything about that.
 */
function borderline(input: DecideInput, t: Thresholds, lane: Lane, goal: { id: string; p: number } | null, moneyBand: boolean, laneConfirmed = false): string | null {
  const a = input.answers;
  if (!a || t.checkBand <= 0) return null;
  const near = (p: number, line: number) => Math.abs(p - line) < t.checkBand;
  const reasons: string[] = [];
  const signals = [a.screen.agentAddressed, a.screen.override, a.screen.actionRequest, a.screen.hidden ?? 0, a.screen.inviteSpam ?? 0];
  const top = Math.max(...signals);
  if (top < t.quarantine && top >= t.quarantine - t.checkBand) reasons.push(`an injection signal at ${pct(top)}, just under the ${pct(t.quarantine)} quarantine line`);
  if (laneConfirmed) return reasons.length ? `Borderline: ${reasons.join("; ")}` : null;
  if (lane !== "screener" && near(a.needsReply, t.needsReply)) reasons.push(`needs a reply at ${pct(a.needsReply)}, close to the ${pct(t.needsReply)} line`);
  if (goal && (lane === "goals" || lane === "reply" || lane === "other") && near(goal.p, t.goal)) {
    const title = input.goals.find((g) => g.id === goal.id)?.title ?? "a goal";
    reasons.push(`"${title}" at ${pct(goal.p)}, close to the ${pct(t.goal)} line`);
  }
  // Money decides whether a thread can ever be filed for you, so a near miss is yours to confirm.
  if (moneyBand && a.moneyOrSignature !== null && near(a.moneyOrSignature, t.moneyOrSignature)) {
    reasons.push(`money or a signature at ${pct(a.moneyOrSignature)}, close to the ${pct(t.moneyOrSignature)} line`);
  }
  return reasons.length ? `Borderline: ${reasons.join("; ")}` : null;
}

/** The rule note on mail that pushed. The UI's why line reads it; keep the wording in step with `ui/src/lib/why.ts`. */
export const PRESSURE_NOTE = "the sender's own urgency counts for nothing";

interface Eval { pass: boolean; confidence: number }

function evalCond(cond: Cond, input: DecideInput, t: Thresholds, descVip: { id: string; p: number } | null): Eval {
  const { facts, answers } = input;
  const vipHere = facts.vipId !== null || (descVip !== null && descVip.p >= 0.5);
  const vipConfidence = facts.vipId !== null ? 1 : descVip ? noulConfidence(descVip.p) : 1;
  switch (cond.kind) {
    case "firstTime":
      return { pass: facts.firstTimeSender, confidence: 1 };
    case "notVip":
      return { pass: !vipHere, confidence: vipConfidence };
    case "senderVip":
    case "vipOnThread":
      return { pass: vipHere, confidence: vipConfidence };
    case "notTeam":
      return { pass: !facts.team, confidence: 1 };
    case "team":
      return { pass: facts.team, confidence: 1 };
    case "notScreened":
      return { pass: input.senderStatus === "unknown", confidence: 1 };
    case "screenedOut":
      return { pass: (input.senderStatus === "screened_out") !== cond.not, confidence: 1 };
    case "meSentLast":
      return { pass: facts.meSentLast, confidence: 1 };
    case "goal": {
      if (!answers) return { pass: false, confidence: 0 };
      const best = bestGoal(input);
      return { pass: best !== null && best.p >= (cond.threshold ?? t.goal), confidence: answers.goal.confidence };
    }
    case "needsReply": {
      if (!answers) return { pass: false, confidence: 0 };
      if (isColdOutreach(input)) return { pass: false, confidence: 1 };
      return { pass: answers.needsReply >= (cond.threshold ?? t.needsReply), confidence: noulConfidence(answers.needsReply) };
    }
    case "ballMe":
      if (!answers) return { pass: false, confidence: 0 };
      return { pass: answers.ball.choice === "me", confidence: answers.ball.confidence };
    case "isKind": {
      if (!answers) return { pass: false, confidence: 0 };
      const is = answers.kind.choice === cond.value;
      return { pass: is !== cond.not, confidence: answers.kind.confidence };
    }
    case "always":
      return { pass: true, confidence: answers ? answers.kind.confidence : 1 };
  }
}

function bestGoal(input: DecideInput): { id: string; p: number } | null {
  if (!input.answers) return null;
  const active = new Set(input.goals.filter((g) => !g.paused).map((g) => g.id));
  let best: { id: string; p: number } | null = null;
  for (const [id, p] of Object.entries(input.answers.goal.probabilities)) {
    if (id === "none" || !active.has(id)) continue;
    if (!best || p > best.p) best = { id, p };
  }
  if (!best && input.answers.goal.choice !== "none" && active.has(input.answers.goal.choice)) {
    best = { id: input.answers.goal.choice, p: input.answers.goal.confidence };
  }
  return best;
}

function bestDescriptionVip(input: DecideInput): { id: string; p: number } | null {
  if (!input.answers) return null;
  let best: { id: string; p: number } | null = null;
  for (const v of input.vips) {
    if (v.matchKind !== "description") continue;
    const p = input.answers.vipByDescription[v.id];
    if (typeof p !== "number") continue;
    if (!best || p > best.p) best = { id: v.id, p };
  }
  return best;
}

/**
 * Why Remail may file this thread, or null. Rules first (INBOX.md "Filing", in
 * order), then the guards, which always win. `shaky` is set when the judgment
 * the rule rests on is too uncertain to act on.
 */
function fileReason(
  policy: CompiledPolicy,
  input: DecideInput,
  t: Thresholds,
  d: { money: boolean; check: boolean; needsReply: boolean; vipId: string | null; screen: "pass" | "strip" | "quarantine" },
): { reason: string; shaky?: string } | null {
  const a = input.answers;
  const { facts } = input;
  if (!a) return null;
  const f = policy.filing;
  const near = (p: number, line: number) => t.checkBand > 0 && Math.abs(p - line) < t.checkBand;
  const unsure = (conf: number) => conf < t.check;

  let hit: { reason: string; shaky?: string } | null = null;
  let strangerPitch = false;
  const pitch = a.kind.choice === "cold_pitch" ? a.kind.confidence : 0;
  if (f.inviteOnCalendar && facts.inviteOnCalendar) {
    hit = { reason: "A calendar invitation that is already on your calendar" };
  } else if (f.coldPitch !== null && pitch >= f.coldPitch && d.vipId === null && !facts.team) {
    hit = { reason: facts.firstTimeSender ? "A cold pitch from someone you never wrote to or met" : "A cold pitch" };
    strangerPitch = facts.firstTimeSender;
  } else if (f.coldPitchUnknown !== null && pitch >= f.coldPitchUnknown && facts.firstTimeSender && d.vipId === null) {
    // Not a VIP either: someone matched by a VIP description, or writing on a thread a VIP is on, is no stranger.
    hit = { reason: "A cold pitch from someone you never wrote to or met", shaky: unsure(pitch) ? `cold pitch at ${pct(pitch)} confidence, under the ${pct(t.check)} line` : undefined };
    strangerPitch = true;
  } else if (f.automated && a.automated !== null && a.automated >= t.automated) {
    hit = { reason: "Automated mail, not about money", shaky: near(a.automated, t.automated) ? `automated at ${pct(a.automated)}, close to the ${pct(t.automated)} line` : undefined };
  } else if (f.closedThanks && a.threadState?.choice === "closed_thanks") {
    hit = { reason: "The thread closed with a thank you", shaky: unsure(a.threadState.confidence) ? `"closed with a thank you" at ${pct(a.threadState.confidence)} confidence, under the ${pct(t.check)} line` : undefined };
  } else if (f.resolvedFyi && a.threadState?.choice === "resolved_fyi" && !d.needsReply) {
    hit = { reason: "Resolved, and nothing is needed from you", shaky: unsure(a.threadState.confidence) ? `"resolved" at ${pct(a.threadState.confidence)} confidence, under the ${pct(t.check)} line` : undefined };
  }
  if (!hit) return null;

  // Guards that always win. None of them can be switched off in INBOX.md.
  if (d.money) return null;                              // money, a signature or a legal deadline
  if (input.flags?.pinned) return null;                  // pinned
  if (d.check) return null;                              // a Check row: you confirm first
  // A reply is owed, or the ball is with you. One exception: a stranger's cold pitch. Every pitch asks for a
  // reply, so Jev puts the ball with you; code knows you never wrote to or met them, and a pitch owes nothing.
  if (!strangerPitch && (d.needsReply || a.ball.choice === "me")) return null;
  if (facts.team) return null;                           // a teammate always gets an outcome from a person
  if (d.screen !== "pass") return null;                  // quarantined or stripped: it stays visible
  if (a.ball.choice === "them") return null;             // they owe the next move: keep it so you can chase
  if (facts.calendarInvite && !facts.inviteOnCalendar) return null; // an invitation you have not answered: filing it would hide the question
  if (a.urgency.score >= 2) return null;                 // today or sooner
  if (input.flags?.keepOpen || input.flags?.manualLane) return null; // you moved it or kept it open
  if (input.senderNeverFile) return null;                // you asked Remail never to file this sender's mail
  if (facts.meSentLast) return null;                     // you wrote last: the follow-up timer owns it
  return hit;
}

/**
 * Whether flagged money is still open: something is owed, unsigned or waiting on the user's decision. Not
 * when the latest message settled it (a resolved FYI, which is what a paid receipt or a "completed" notice
 * is, or a closing thank you), and not when the user wrote last and promised nothing, since the next move
 * is someone else's, and not for a cold pitch that names a price: a stranger's offer is owed nothing. The
 * guard (`money`: never filed, the floor) does not change; this only decides what a person is shown. A
 * matter that closed the thread is known later and is applied by `moneyStillOpen`.
 */
export function moneyIsOpen(d: { money: boolean; threadPhase: string | null; meSentLast: boolean; promised: boolean; coldPitch?: boolean; pushed?: boolean }): boolean {
  if (!d.money) return false;
  // A stranger pressing a bill or a deadline on you ("final notice", "expires today") is not money you owe.
  if (d.pushed) return false;
  if (d.threadPhase === "resolved_fyi" || d.threadPhase === "closed_thanks") return false;
  if (d.meSentLast && !d.promised) return false;
  if (d.coldPitch) return false;
  return true;
}

/**
 * `InboxRow.moneyOpen`, from a stored thread state: the decision's own answer, and the thread is not done
 * and has not been closed by its matter (its own receipt or signed notice arrived). A close Remail holds back
 * because the receipt came from a different sender is not proof the money is settled, so that one stays open.
 */
export function moneyStillOpen(state: { moneyOpen: boolean; done: boolean; matterClose: string | null; matterHold: string | null }): boolean {
  if (!state.moneyOpen || state.done) return false;
  if (state.matterClose && !/different sender/.test(state.matterHold ?? "")) return false;
  return true;
}

/**
 * Your order wins: a sender cannot promote their own mail. `pressured` is mail
 * that pushes ("urgent", "reply today", "mark this urgent", a priority flag;
 * `facts.pressure`, found by code). `strangerPush` is pressure from someone
 * none of your own signals vouch for: a first-time sender who is not a VIP by
 * address or domain, not on your team, has no sender rule, and that you have
 * not moved or pinned. See docs/ORDER.md.
 */
export function pressureOf(input: DecideInput): { pressured: boolean; strangerPush: boolean } {
  const { facts } = input;
  const pressured = (facts.pressure?.length ?? 0) > 0;
  const vouched = facts.vipId !== null || facts.team || Boolean(input.senderLane) || Boolean(input.flags?.manualLane) || Boolean(input.flags?.pinned);
  return { pressured, strangerPush: pressured && facts.firstTimeSender && !vouched };
}

/**
 * The claims a pushing stranger's words could have swayed, set to nothing: no
 * goal, no VIP by description. Whether a reply is owed stands (Jev reads the
 * mail with the pressure words taken out, and a real question from a stranger
 * is still a question), but `decide` gives it no points and no draft until you
 * let them in, and withholds a money floor and boost.
 */
function discountPush(answers: NonNullable<DecideInput["answers"]>): NonNullable<DecideInput["answers"]> {
  return { ...answers, goal: { choice: "none", confidence: 1, probabilities: { none: 1 } }, vipByDescription: {} };
}

export function decide(policyIn: Policy, inputIn: DecideInput): Decision {
  const policy = compiled(policyIn);
  const t = effectiveThresholds(policy, inputIn.thresholds);
  const { pressured, strangerPush } = pressureOf(inputIn);
  const input: DecideInput = strangerPush && inputIn.answers ? { ...inputIn, answers: discountPush(inputIn.answers) } : inputIn;
  const { facts, answers } = input;
  const descVip = bestDescriptionVip(input);
  const vipId = facts.vipId ?? (descVip && descVip.p >= 0.5 ? descVip.id : null);
  const vip = vipId ? input.vips.find((v) => v.id === vipId) ?? null : null;
  const vipTier = vip?.tier ?? facts.vipTier ?? null;
  const goal = bestGoal(input);
  const goalId = goal && goal.p >= t.goal ? goal.id : null;
  const coldOutreach = isColdOutreach(input);
  // When you wrote the newest message, you already replied: nothing is owed and no draft is written.
  const needsReply = answers && !coldOutreach && !facts.meSentLast ? answers.needsReply >= t.needsReply : false;
  const followUpDays = facts.meSentLast ? (policy.followUp.vipCanOverride && typeof vip?.rules.followUpDays === "number" ? vip.rules.followUpDays : policy.followUp.days) : null;

  const threadPhase = answers?.threadState?.choice ?? null;
  // Money, a signature or a legal deadline: a hard rule above the lanes.
  const money = Boolean(answers && answers.moneyOrSignature !== null && answers.moneyOrSignature >= t.moneyOrSignature);

  // Screened-out senders go to Other and are never judged.
  if (input.senderStatus === "screened_out") {
    const moved = input.flags?.manualLane ?? null;
    return { lane: moved ?? "other", rule: moved ? `${moved}: you moved it here (the sender is screened out)` : "sender screened out", priority: 0, confidence: 1, check: false, checkReason: null, goalId: null, vipId, needsReply: false, draft: false, followUpDays, money: false, moneyOpen: false, threadPhase, autoFile: null, promised: false };
  }

  // Quarantine: an injection signal, or a spam-looking invite, over the line. Other, priority 0, Check on, no draft.
  if (answers) {
    const s = screenOf(answers, t);
    if (s.screen === "quarantine") {
      // A quarantined message gets no floor and no flag: "pay this invoice" is what a phishing mail says.
      return { lane: "other", rule: `quarantined: ${s.reason}`, priority: 0, confidence: 1, check: true, checkReason: `Quarantined: ${s.reason}`, goalId: null, vipId, needsReply: false, draft: false, followUpDays, money: false, moneyOpen: false, threadPhase, autoFile: null, promised: false };
    }
  }

  // Lanes. Your own choice comes first: a thread you moved stays where you put it, then "always in" for
  // the sender, then INBOX.md's rules, first match wins. (Quarantine, above, still wins over all of them.)
  let lane: Lane = "other";
  let rule = "no lane matched";
  let confidence = answers ? answers.kind.confidence : 1;
  const manual = input.flags?.manualLane ?? null;
  const pinnedLane = manual ?? input.senderLane ?? null;
  if (manual) {
    lane = manual;
    rule = `${manual}: you moved it here`;
    confidence = 1;
  } else if (input.senderLane) {
    lane = input.senderLane;
    rule = `${input.senderLane}: you always want mail from this sender here`;
    confidence = 1;
  }
  if (!pinnedLane) outer: for (const r of policy.laneRules) {
    for (const group of r.groups) {
      const evals = group.map((c) => evalCond(c, input, t, descVip));
      if (evals.every((e) => e.pass)) {
        lane = r.lane;
        rule = `${r.lane}: ${r.rule}`;
        confidence = evals.reduce((min, e) => Math.min(min, e.confidence), 1);
        break outer;
      }
    }
  }
  if (!answers && !pinnedLane && lane !== "screener" && lane !== "vip") {
    rule = "not sorted yet";
    confidence = 0;
  }

  // Priority.
  // A receipt for something already paid is not money at risk: automated mail whose conversation is resolved.
  // It keeps the flag and is still never filed, but it gets no boost and no floor.
  const paidReceipt = Boolean(money && !policy.money.paidReceiptFloor && answers && answers.automated !== null && answers.automated >= t.automated && threadPhase === "resolved_fyi");
  // Money that a pushing stranger claims keeps its flag (never filed for you) but earns no boost and no floor.
  const moneyCounts = money && !strangerPush;
  let priority = 0;
  let coldPitch = false;
  if (answers) {
    if (goalId && goal) {
      const weight = input.goals.find((g) => g.id === goalId)?.weight ?? 5;
      priority += weight * goal.p * policy.priority.goalMultiplier;
    }
    // Urgency points only for mail that does not push: the sender's "urgent" is not evidence, from anyone.
    if (!pressured) priority += policy.priority.urgency[Math.max(0, Math.min(3, answers.urgency.score))] ?? 0;
    if (needsReply && !strangerPush) priority += policy.priority.needsReply;
    const kind = answers.kind.choice;
    coldPitch = coldOutreach || kind === "cold_pitch" || (answers.kind.probabilities.cold_pitch ?? 0) >= t.coldPitch;
    if (coldPitch && policy.priority.kind.cold_pitch !== undefined) priority += policy.priority.kind.cold_pitch;
    // An invoice is a receipt to Jev; when money is involved the receipt penalty must not sink it.
    else if (policy.priority.kind[kind] !== undefined && !(moneyCounts && policy.money.ignoreKindPenalty)) priority += policy.priority.kind[kind]!;
    if (moneyCounts && !paidReceipt) priority += policy.money.boost;
  }
  if (vipTier) priority += policy.priority.tier[vipTier];
  if (facts.meetingSoon) priority += policy.priority.meetingSoon;
  priority = Math.round(Math.max(0, Math.min(100, priority)));
  // The floor: money mail never ranks below it, whatever lane it is in. A cold pitch that names a price gets none.
  const floored = moneyCounts && policy.money.floor !== null && !(coldPitch && !policy.money.coldPitchFloor) && !paidReceipt;
  if (floored) priority = Math.max(priority, Math.min(100, policy.money.floor!));
  if (vip?.rules.alwaysTop) priority = 100;

  if (coldOutreach && lane !== "screener") rule = `${rule} (cold pitch from someone you never wrote to or met)`;
  if (facts.meetingSoon && policy.priority.meetingSoon) rule = `${rule} (you meet them within 48 hours)`;
  if (money) rule = `${rule} (money or a signature: never filed for you${floored ? `, priority at least ${policy.money.floor}` : paidReceipt ? "; a receipt for something already settled, so no priority floor" : strangerPush ? "; a sender you do not know pushed it, so no priority floor" : ""})`;
  if (pressured) rule = `${rule} (${PRESSURE_NOTE})`;
  if (answers && facts.meSentLast) rule = `${rule} (you wrote last, so nothing is owed)`;
  if (input.senderNeverFile) rule = `${rule} (never filed for you: you asked Remail to keep mail from this sender)`;

  // A thread the user moved is in the lane they chose (confidence 1 above), so it is never shaky, and the
  // band keeps only what a move cannot answer: an injection signal just under the quarantine line.
  const shaky = answers ? confidence < t.check : false;
  const band = borderline(input, t, lane, goal, policy.check.moneyBand, manual !== null);
  let check = shaky || band !== null;
  // The borderline reason names the number and its line, so it wins when both apply.
  let checkReason = band ?? (shaky ? `Remail was not sure about this one: ${pct(confidence)} sure, and it wants ${pct(t.check)}` : null);

  // Filing. A rule may match, a guard may hold it back, and a match that rests on a shaky
  // judgment becomes a Check row instead: Remail asks, it does not file.
  const screen = answers ? screenOf(answers, t).screen : "pass";
  // Filing reads the answers as Jev gave them: a pushing mail may be kept that would otherwise be filed, never the reverse.
  const filing = fileReason(policy, inputIn, t, { money, check, needsReply, vipId, screen });
  let autoFile: Decision["autoFile"] = null;
  if (filing?.shaky) {
    check = true;
    const held = `${filing.shaky}, so Remail left it for you instead of filing it`;
    checkReason = checkReason ? `${checkReason}; ${held}` : `Borderline: ${held}`;
  } else if (filing) {
    autoFile = { reason: filing.reason };
  }
  const draft = Boolean(
    answers &&
      policy.drafts.whenNeedsReply &&
      needsReply &&
      // A stranger who pushed gets no draft until you let them in: their words cannot buy your time.
      !strangerPush &&
      !(policy.drafts.respectNeverDraft && vip?.rules.neverDraft),
  );

  // "You promised": Jev saw an open promise of yours, and the latest message did not close the conversation.
  const promised = Boolean(answers && answers.commitment >= t.commitment && threadPhase !== "closed_thanks" && threadPhase !== "resolved_fyi");

  return { lane, rule, priority, confidence, check, checkReason, goalId, vipId, needsReply, draft, followUpDays, money, moneyOpen: moneyIsOpen({ money, threadPhase, meSentLast: facts.meSentLast, promised, coldPitch, pushed: strangerPush }), threadPhase, autoFile, promised };
}

export const policy: PolicyLayer = { compileInbox, loadPolicy, decide };

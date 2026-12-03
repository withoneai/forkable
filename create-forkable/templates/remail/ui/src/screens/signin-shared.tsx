import type { MeResponse } from "@remail/core/api-types";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useOneConnect } from "@withone/connect/react";
import { INBOX_ROW_DEFAULTS, type InboxRow } from "@remail/core/api-types";
import type { Lane } from "@remail/core/types";
import { api } from "@/lib/api";
import { useMailbox } from "@/lib/mailbox";
import { keys } from "@/lib/queries";
import { toast } from "@/lib/toast";
import gmail from "@/assets/logos/gmail.svg";
import outlook from "@/assets/logos/outlook-mail.svg";

// The two real actions on the sign-in screen: Sign in with One, and the Acme sample.
export function useSignIn() {
  const { me, select } = useMailbox();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [sampleBusy, setSampleBusy] = useState(false);
  const connect = useOneConnect({
    authorizeUrl: "/api/one/authorize",
    connector: "gmail",
    onSuccess: () => { void qc.invalidateQueries({ queryKey: keys.me }).then(() => nav("/start")); },
    onError: (message) => toast({ title: "Sign in did not finish", detail: message, tone: "destructive" }),
  });
  const openSample = async () => {
    setSampleBusy(true);
    try {
      const m = await api.createSampleMailbox();
      await qc.invalidateQueries({ queryKey: keys.me });
      select(m.id);
      // The sample has no setup screen: it opens on Next, where the first tips are (docs/ONBOARDING.md).
      const learned = qc.getQueryData<MeResponse>(keys.me)?.onboarding?.learned ?? [];
      nav(!m.onboarded ? "/start" : learned.includes("pick") ? "/inbox/vip" : "/next");
    } catch (e) {
      toast({ title: "Could not open the sample", detail: (e as Error).message, tone: "destructive" });
    } finally {
      setSampleBusy(false);
    }
  };
  return {
    me,
    configured: me?.connect.configured ?? false,
    connecting: connect.status === "connecting",
    signIn: connect.open,
    sampleBusy,
    openSample: () => void openSample(),
  };
}

export function ProviderLogos({ className }: { className?: string }) {
  return (
    <span className={className}>
      <img src={gmail} alt="Gmail" className="size-4" />
      <img src={outlook} alt="Outlook" className="size-4" />
    </span>
  );
}

// A slice of the Acme sample as real inbox rows, so the sign-in preview is
// drawn by the same `Row` the inbox uses and can never drift from it.
const GOALS = {
  // The short titles are the ones the sample app shows, so the preview and the product say the same words.
  seed: { id: "preview-goal-seed", title: "Close the seed round", shortTitle: "Close seed round" },
  hire: { id: "preview-goal-hire", title: "Hire 2 senior engineers", shortTitle: "Senior engineers" },
  partners: { id: "preview-goal-partners", title: "Land 3 design partners", shortTitle: "Design partners" },
} as const;

type SampleInput = {
  lane: Lane; from: string; subject: string; snippet: string; minutesAgo: number; unread?: boolean;
  goal?: keyof typeof GOALS; vip?: boolean; draft?: boolean; needsReply?: boolean;
};

function sampleRow(s: SampleInput, i: number, now: number): InboxRow {
  const slug = s.from.toLowerCase().replace(/[^a-z]+/g, ".");
  return {
    ...INBOX_ROW_DEFAULTS,
    threadId: `preview-${i}`,
    lane: s.lane,
    subject: s.subject,
    snippet: s.snippet,
    from: { name: s.from, email: `${slug}@example.com` },
    lastMessageAt: new Date(now - s.minutesAgo * 60_000).toISOString(),
    messageCount: 1,
    priority: 0,
    confidence: 0.95,
    check: false,
    checkReason: null,
    goal: s.goal ? GOALS[s.goal] : null,
    vip: s.vip ? { id: `preview-vip-${i}`, name: s.from, tier: "key" } : null,
    kind: null,
    needsReply: s.needsReply ?? !!s.draft,
    urgency: 0,
    summary: null,
    hasDraft: !!s.draft,
    screen: "pass",
    snoozedUntil: null,
    replyLater: false,
    unread: !!s.unread,
    invite: null,
    followUpDue: false,
  };
}

// The preview never types a date: last month's invoice and a flight next week, counted from today like the sample inbox itself.
const monthDay = (d: Date) => d.toLocaleDateString("en-US", { month: "long", day: "numeric" });
const LAST_MONTH = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1).toLocaleDateString("en-US", { month: "long" });
const FLIGHT_DAY = (() => {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7) - 1); // the Thursday before the first Friday a week out
  return monthDay(d);
})();

const SAMPLE: SampleInput[] = [
  { lane: "vip", from: "Priya Nair", subject: "Term sheet redlines, need you by Thursday", snippet: "Quick one before our IC meets Thursday.", minutesAgo: 17, unread: true, vip: true, goal: "seed" },
  { lane: "vip", from: "Riley Chen", subject: "Offsite date: need a decision today", snippet: "The venue will only hold both dates until 5pm.", minutesAgo: 5, unread: true, vip: true, draft: true },
  { lane: "vip", from: "Victor Lang", subject: "Board deck for next week", snippet: "Can you send the deck by Tuesday evening?", minutesAgo: 120, unread: true, vip: true, goal: "seed", draft: true },
  { lane: "vip", from: "Marcus Lee", subject: "Re: Q4 hiring plan", snippet: "Both finalists cleared the last loop yesterday.", minutesAgo: 60, vip: true, goal: "hire", draft: true },
  { lane: "vip", from: "Elena Ruiz", subject: "Pilot results and next steps", snippet: "The four week pilot wrapped on Friday.", minutesAgo: 180, vip: true, goal: "partners" },
  { lane: "goals", from: "Rosa Delgado", subject: "Option pool: need your pick before we send", snippet: "Two versions of the cap table are attached.", minutesAgo: 60, unread: true, goal: "seed", draft: true },
  { lane: "goals", from: "Grace Lindqvist", subject: "Data room access", snippet: "Could you add our two associates?", minutesAgo: 660, unread: true, goal: "seed" },
  { lane: "goals", from: "Sam Okafor", subject: "Intro: you and Lena from Initech", snippet: "Lena runs platform at Initech and asked to meet.", minutesAgo: 360, unread: true, goal: "partners", draft: true },
  { lane: "goals", from: "Leo Martins", subject: "SSO timeline before we roll out wider", snippet: "Security needs a date before the next phase.", minutesAgo: 480, goal: "partners" },
  { lane: "goals", from: "Hannah Brooks", subject: "Two senior profiles for the backend role", snippet: "Both are open to a call this week.", minutesAgo: 1080, goal: "hire", draft: true },
  { lane: "reply", from: "Wes Carter", subject: "Escalation: exports failing since Monday", snippet: "Three customers have written in about it.", minutesAgo: 180, unread: true, draft: true },
  { lane: "reply", from: "Ben Adler", subject: "Q3 filing ready for your signature", snippet: "Please sign by Friday so we file on time.", minutesAgo: 840, unread: true, needsReply: true },
  { lane: "reply", from: "Dmitri Volkov", subject: "PO number for invoice 10482", snippet: "Finance cannot release it without one.", minutesAgo: 1500, draft: true },
  { lane: "reply", from: "Frank Molinari", subject: "Lease renewal for Suite 410", snippet: "The current term ends in two months.", minutesAgo: 2900, needsReply: true },
  { lane: "reply", from: "Tariq Rahman", subject: "Coffee?", snippet: "In town next week if you have half an hour.", minutesAgo: 3000, draft: true },
  { lane: "other", from: "GitHub", subject: "Merged: Rate limit the export endpoint (#412)", snippet: "1 commit merged into main.", minutesAgo: 240 },
  { lane: "other", from: "Figma", subject: `Your Figma invoice for ${LAST_MONTH}`, snippet: "Your invoice is ready to view.", minutesAgo: 660 },
  { lane: "other", from: "The Product Weekly", subject: "How the best PMs run discovery", snippet: "This week: five interviews, one decision.", minutesAgo: 900 },
  { lane: "other", from: "Skyline Air", subject: `Your receipt: SFO to AUS, ${FLIGHT_DAY}`, snippet: "Thanks for flying with us.", minutesAgo: 4400 },
  { lane: "other", from: "Amazon Web Services", subject: "Invoice available", snippet: `Your ${LAST_MONTH} invoice is available.`, minutesAgo: 3000 },
  { lane: "screener", from: "Nadia Hassan", subject: "Speaking slot at Umbrella Summit", snippet: "We would love to have you on the founder panel.", minutesAgo: 240, unread: true },
  { lane: "screener", from: "Alex Kim", subject: "Quick question about your onboarding", snippet: "I run growth at a company your size.", minutesAgo: 120, unread: true },
  { lane: "screener", from: "Yusuf Demir", subject: "Partnership between Wonka Labs and Acme", snippet: "I think there is a fit between our teams.", minutesAgo: 780 },
  { lane: "screener", from: "Tyler Brooks", subject: "Pipeline for Acme in Q4", snippet: "We book meetings for teams like yours.", minutesAgo: 300 },
];

/** The preview's rows, timed against now so "5m" and "2h" stay true. */
export function sampleRows(now = Date.now()): InboxRow[] {
  return SAMPLE.map((s, i) => sampleRow(s, i, now));
}
/** The counts a fresh Acme sample opens with. */
export const LANE_COUNTS: Record<Lane, number> = { vip: 7, goals: 13, reply: 4, other: 9, screener: 3 };

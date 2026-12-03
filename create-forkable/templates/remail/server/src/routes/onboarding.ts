// First run (docs/ONBOARDING.md): what Remail proposes from the person's own mail, the one setup
// screen's save, and the per-person record of what they have learned and checked off.
import { Hono } from "hono";
import { and, desc, eq, gte } from "drizzle-orm";
import {
  applyOnboardingChange, getMailProvider, newId, onboardingView, parseOnboardingChange, proposeGoals, proposeVips, schema, sync,
  type Db, type OnboardingChange, type OnboardingState, type OnboardingSuggestions, type OnboardingView,
} from "@remail/core";
import type { AppEnv, Deps } from "../deps.js";
import { badRequest, HttpError } from "../errors.js";
import { currentUser } from "../session.js";
import { loadMailboxCtx, readJson } from "./lib.js";

export const onboardingRoutes = new Hono<AppEnv>();

/** How far back the goal proposal reads synced mail. */
const PROPOSAL_DAYS = 45;
const PROPOSAL_THREADS = 600;

/** The person's onboarding view, for /me. */
export async function onboardingFor(_deps: Deps, user: { id: string; onboarding?: OnboardingState | null }): Promise<OnboardingView> {
  return onboardingView(user.onboarding ?? {});
}

/** One change to a person's state, row-locked: two sent together (a send is also a first answered card) both land. */
export async function applyForUser(db: Db, userId: string, change: OnboardingChange) {
  return db.transaction(async (tx) => {
    const [r] = await tx.select({ onboarding: schema.users.onboarding, createdAt: schema.users.createdAt }).from(schema.users).where(eq(schema.users.id, userId)).limit(1).for("update");
    const before = (r?.onboarding ?? {}) as OnboardingState;
    const after = applyOnboardingChange(before, change);
    await tx.update(schema.users).set({ onboarding: after }).where(eq(schema.users.id, userId));
    return { row: r, before, after };
  });
}

/** Seconds since the person's user row was made: the "time to first useful outcome" line in the log. */
function since(createdAt: Date): string {
  return `${Math.round((Date.now() - createdAt.getTime()) / 1000)}s after the first visit`;
}

// What Remail proposes on the setup screen. Goals come from the mail synced so far (code, no model);
// VIPs from sent mail. A failed sent-mail read says so instead of looking like nobody.
onboardingRoutes.get("/mailboxes/:id/onboarding/suggestions", async (c) => {
  const { ctx, mailbox, user, db } = await loadMailboxCtx(c);
  const after = new Date(Date.now() - PROPOSAL_DAYS * 86_400_000);
  const threads = await db.select({ subject: schema.threads.subject, snippet: schema.threads.snippet }).from(schema.threads)
    .where(and(eq(schema.threads.mailboxId, mailbox.id), gte(schema.threads.lastMessageAt, after)))
    .orderBy(desc(schema.threads.lastMessageAt)).limit(PROPOSAL_THREADS);
  let vipsFailed = false;
  const sent = await getMailProvider(mailbox.mailProvider).sentTo(ctx, 50).catch((err: unknown) => {
    vipsFailed = true;
    console.log(`[remail] onboarding: sent mail not read for ${mailbox.id}: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  });
  const body: OnboardingSuggestions = {
    goals: proposeGoals(threads),
    vips: proposeVips(sent, [mailbox.address, user.email]).map((v) => ({ ...v, reason: v.sentCount === 1 ? "You wrote to them once recently" : `You wrote to them ${v.sentCount} times recently` })),
    ...(vipsFailed ? { vipsFailed: true } : {}),
    basis: threads.length,
  };
  return c.json(body);
});

interface SetupInput {
  vips?: { name?: unknown; email?: unknown }[];
  goals?: { title?: unknown; detail?: unknown }[];
  timezone?: unknown;
}

const MAX_SETUP_GOALS = 3;
const MAX_SETUP_VIPS = 8;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// The setup screen's "Start with these" (or "Skip for now", with nothing in it): one request, so the
// mailbox is never left half set up, and one re-decide for all of it.
onboardingRoutes.post("/mailboxes/:id/onboarding/setup", async (c) => {
  const { ctx, mailbox, user, db } = await loadMailboxCtx(c);
  const input = await readJson<SetupInput>(c);
  const vips = Array.isArray(input.vips) ? input.vips : [];
  const goals = Array.isArray(input.goals) ? input.goals : [];
  if (vips.length > MAX_SETUP_VIPS) throw badRequest(`At most ${MAX_SETUP_VIPS} VIPs from setup`);
  if (goals.length > MAX_SETUP_GOALS) throw badRequest(`At most ${MAX_SETUP_GOALS} goals from setup`);
  const cleanVips = vips.map((v) => ({ name: typeof v.name === "string" ? v.name.trim() : "", email: typeof v.email === "string" ? v.email.trim().toLowerCase() : "" }));
  if (cleanVips.some((v) => !v.name || !EMAIL.test(v.email))) throw badRequest("Each VIP needs a name and an email address");
  const cleanGoals = goals.map((g) => ({ title: typeof g.title === "string" ? g.title.trim().slice(0, 120) : "", detail: typeof g.detail === "string" ? g.detail.trim().slice(0, 400) : "" }));
  if (cleanGoals.some((g) => !g.title)) throw badRequest("A goal needs a title");
  const tz = typeof input.timezone === "string" && input.timezone.length < 64 && isZone(input.timezone) ? input.timezone : null;

  const added = await db.transaction(async (tx) => {
    const haveVips = new Set((await tx.select({ match: schema.vips.match }).from(schema.vips).where(eq(schema.vips.mailboxId, mailbox.id))).map((v) => v.match.toLowerCase()));
    const newVips = cleanVips.filter((v, i, all) => !haveVips.has(v.email) && all.findIndex((x) => x.email === v.email) === i);
    if (newVips.length) await tx.insert(schema.vips).values(newVips.map((v) => ({ id: newId("vip"), mailboxId: mailbox.id, name: v.name, matchKind: "address" as const, match: v.email, tier: "key" as const })));
    const have = await tx.select({ title: schema.goals.title, position: schema.goals.position }).from(schema.goals).where(eq(schema.goals.mailboxId, mailbox.id));
    const titles = new Set(have.map((g) => g.title.toLowerCase()));
    let next = have.reduce((m, g) => Math.max(m, g.position), -1) + 1;
    // In the order ticked: that order is the goal order (docs/ORDER.md).
    const newGoals = cleanGoals.filter((g) => !titles.has(g.title.toLowerCase()));
    if (newGoals.length) await tx.insert(schema.goals).values(newGoals.map((g) => ({ id: newId("goal"), mailboxId: mailbox.id, title: g.title, detail: g.detail, weight: 7, position: next++ })));
    const patch: Partial<typeof schema.settings.$inferInsert> = { onboarded: true, updatedAt: new Date() };
    if (tz && !ctx.settings.timezone) patch.timezone = tz;
    await tx.update(schema.settings).set(patch).where(eq(schema.settings.mailboxId, mailbox.id));
    return { vips: newVips.length, goals: newGoals.length };
  });
  console.log(`[remail] first run: setup done for ${mailbox.id} (${added.vips} VIPs, ${added.goals} goals) ${since(user.createdAt)}`);
  if (added.goals > 0) {
    await applyForUser(db, user.id, { done: "goal" });
    await sync.invalidateJudgments(ctx, "goals-changed");
  }
  if (added.vips > 0 || added.goals > 0) {
    await sync.redecide(ctx);
    void c.get("deps").scheduler.kick(mailbox.id);
  }
  return c.json(added);
});

// One mark: a tip learned, a checklist item done, tips or the checklist turned off. The closed list is in core.
onboardingRoutes.post("/onboarding", async (c) => {
  const deps = c.get("deps");
  const user = await currentUser(c, { create: false });
  if (!user) throw new HttpError(401, "unauthorized", "Not signed in");
  const change = parseOnboardingChange(await readJson<unknown>(c));
  if (!change) throw badRequest("Send one of: learned, done, tipsOff, checklistHidden, with a known value");
  const { row, before, after } = await applyForUser(deps.db, user.id, change);
  if ("learned" in change && change.learned === "pick" && !before.learned?.pick && row) console.log(`[remail] first run: first card answered ${since(row.createdAt)}`);
  return c.json(await onboardingFor(deps, { id: user.id, onboarding: after }));
});

// "Show it again" in Settings: the person's tips and checklist start over, and this mailbox's setup
// screen comes back. The sample has no setup screen, so it stays set up.
onboardingRoutes.post("/mailboxes/:id/onboarding/reset", async (c) => {
  const { mailbox, user, db } = await loadMailboxCtx(c);
  await db.update(schema.users).set({ onboarding: {} }).where(eq(schema.users.id, user.id));
  if (mailbox.source !== "sample") await db.update(schema.settings).set({ onboarded: false, updatedAt: new Date() }).where(eq(schema.settings.mailboxId, mailbox.id));
  return c.json(await onboardingFor(c.get("deps"), { id: user.id, onboarding: {} }));
});

function isZone(tz: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

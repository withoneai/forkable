import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { HandoffError, draftHeldFor, handoff, loadPolicy, schema, toApiHandoff, writer, type Ctx, type HandoffsResponse, type HandoffSuggestionsResponse, type StartHandoffInput, type Writer } from "@remail/core";
import type { AppEnv, CoreDeps } from "../deps.js";
import { HttpError, badRequest, conflict, notFound } from "../errors.js";
import { detectedEngines } from "./engines.js";
import { loadMailboxCtx, loadThread, readJson } from "./lib.js";

// Hand off (docs/HANDOFF.md). Starting one is only ever this route, behind the person's session: nothing in the
// engine, the judge or the assistant calls it. Taking it back, answering and "check now" are the person's too.

export const handoffRoutes = new Hono<AppEnv>();

/** The engine a hand-off turn runs on: the writer the person picked, else the first that works, like drafts. */
export async function handoffWriter(deps: Pick<CoreDeps, "env" | "oneConnect">, ctx: Ctx): Promise<Writer | null> {
  return writer.pickWriter(ctx, await detectedEngines(deps, ctx.user.id)).catch(() => null);
}

function toHttp(e: unknown): never {
  if (e instanceof HandoffError) {
    if (e.code === "not_found") throw notFound("Hand-off");
    if (e.code === "exists" || e.code === "not_stuck" || e.code === "not_cancelled") throw new HttpError(409, e.code, e.message);
    if (e.code === "limit") throw new HttpError(429, "limit", e.message);
    throw badRequest(e.message);
  }
  throw e;
}

handoffRoutes.get("/mailboxes/:id/threads/:threadId/handoff/suggestions", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const thread = await loadThread(db, mailbox.id, c.req.param("threadId"));
  const days = loadPolicy(ctx.env.ROOT).followUp.days;
  const body: HandoffSuggestionsResponse = { suggestions: await handoff.suggestions(ctx, thread.id, days), existing: await handoff.live(db, thread.id), held: await draftHeldFor(ctx, thread.id) };
  return c.json(body);
});

// The person hands a thread off. The first turn runs right after, in the background; the answer does not wait for it.
handoffRoutes.post("/mailboxes/:id/threads/:threadId/handoff", async (c) => {
  const { ctx, mailbox, db } = await loadMailboxCtx(c);
  const thread = await loadThread(db, mailbox.id, c.req.param("threadId"));
  const input = await readJson<Partial<StartHandoffInput>>(c);
  const row = await handoff.start(ctx, thread.id, { kind: input.kind, goal: input.goal, replace: input.replace === true }).catch(toHttp);
  const deps = c.get("deps");
  void handoffWriter(deps, ctx).then((w) => handoff.pass(ctx, w, { only: row.id })).catch((e) => console.log(`[remail] hand-off ${row.id}: first turn failed: ${String((e as Error).message ?? e)}`));
  return c.json(toApiHandoff(row), 201);
});

handoffRoutes.get("/mailboxes/:id/handoffs", async (c) => {
  const { ctx } = await loadMailboxCtx(c);
  const list = await handoff.list(ctx);
  const body: HandoffsResponse = { handoffs: list, working: list.filter((h) => h.state === "working").length, back: list.filter((h) => h.state !== "working").length };
  return c.json(body);
});

handoffRoutes.post("/mailboxes/:id/handoffs/:handoffId/cancel", async (c) => {
  const { ctx } = await loadMailboxCtx(c);
  return c.json(toApiHandoff(await handoff.cancel(ctx, c.req.param("handoffId")).catch(toHttp)));
});

handoffRoutes.post("/mailboxes/:id/handoffs/:handoffId/resume", async (c) => {
  const { ctx } = await loadMailboxCtx(c);
  const row = await handoff.resume(ctx, c.req.param("handoffId")).catch(toHttp);
  return c.json(toApiHandoff(row));
});

handoffRoutes.post("/mailboxes/:id/handoffs/:handoffId/answer", async (c) => {
  const { ctx } = await loadMailboxCtx(c);
  const { text } = await readJson<{ text?: unknown }>(c);
  const row = await handoff.answer(ctx, c.req.param("handoffId"), text).catch(toHttp);
  const deps = c.get("deps");
  void handoffWriter(deps, ctx).then((w) => handoff.pass(ctx, w, { only: row.id })).catch(() => undefined);
  return c.json(toApiHandoff(row));
});

// Works a working hand-off now instead of at its next check. Counts against its caps like any turn.
handoffRoutes.post("/mailboxes/:id/handoffs/:handoffId/check", async (c) => {
  const { ctx, db } = await loadMailboxCtx(c);
  const id = c.req.param("handoffId");
  const [h] = await db.select().from(schema.handoffs).where(eq(schema.handoffs.id, id)).limit(1);
  if (!h || h.mailboxId !== ctx.mailbox.id) throw notFound("Hand-off");
  if (h.clearedAt || h.state !== "working") throw conflict("Remail is not working on this one right now.");
  await handoff.pass(ctx, await handoffWriter(c.get("deps"), ctx), { only: id });
  const [after] = await db.select().from(schema.handoffs).where(eq(schema.handoffs.id, id)).limit(1);
  return c.json(toApiHandoff(after!));
});

import { Hono } from "hono";
import { NEUTRAL_VOICE_LINES, VOICE_MIN_SAMPLES, learnVoice, saveVoiceLines, voiceInUse, writer, type Ctx, type VoiceInput, type VoiceProfile, type VoiceResponse } from "@remail/core";
import type { AppEnv } from "../deps.js";
import { badRequest } from "../errors.js";
import { detectedEngines } from "./engines.js";
import { loadMailboxCtx, readJson } from "./lib.js";

export const voiceRoutes = new Hono<AppEnv>();

const EMPTY: VoiceProfile = { lines: [], stats: null, sampleSize: 0, learnedAt: null, edited: false };

export function voiceResponse(ctx: Ctx): VoiceResponse {
  const v = ctx.settings.voice ?? EMPTY;
  const inUse = voiceInUse(v) ? (v.edited ? "edited" : "learned") : "neutral";
  const note = inUse !== "neutral"
    ? null
    : v.learnedAt === null
      ? "Remail has not read your sent mail yet, so drafts use a neutral voice."
      : v.sampleSize < VOICE_MIN_SAMPLES
        ? `Remail found ${v.sampleSize} sent ${v.sampleSize === 1 ? "message" : "messages"} and needs at least ${VOICE_MIN_SAMPLES} to learn your voice, so drafts use a neutral voice.`
        : "The voice lines are empty, so drafts use a neutral voice.";
  return { voice: v, inUse, minSamples: VOICE_MIN_SAMPLES, neutralLines: NEUTRAL_VOICE_LINES, note };
}

voiceRoutes.get("/mailboxes/:id/voice", async (c) => {
  const { ctx } = await loadMailboxCtx(c);
  return c.json(voiceResponse(ctx));
});

voiceRoutes.put("/mailboxes/:id/voice", async (c) => {
  const { ctx } = await loadMailboxCtx(c);
  const input = await readJson<Partial<VoiceInput>>(c);
  if (!Array.isArray(input.lines) || input.lines.some((l) => typeof l !== "string")) throw badRequest("lines must be a list of sentences");
  await saveVoiceLines(ctx, input.lines);
  return c.json(voiceResponse(ctx));
});

// On demand: read the sent mail again and replace the profile, the user's edits included.
voiceRoutes.post("/mailboxes/:id/voice/relearn", async (c) => {
  const { ctx } = await loadMailboxCtx(c);
  // The sample learns from counted facts alone, so the keyless demo never calls a model for it.
  const w = ctx.mailbox.source === "sample" ? null : await writer.pickWriter(ctx, await detectedEngines(c.get("deps"), ctx.user.id)).catch(() => null);
  await learnVoice(ctx, w);
  return c.json(voiceResponse(ctx));
});

// Which zone an answer is written in (LAUNCH-CONTRACT, audit D round 3): the request's `tz`, else
// the person's saved zone, else this computer's own. On a local install (not SEARCHABLE_HOSTED) the
// computer's zone is the person's: it is saved at first sign-in, or the first time an answer needs
// it, so an agent that sends no `tz` answers in the person's zone before the web app was ever
// opened. The browser's zone replaces it whenever the person searches in the app (they travel).
// Every envelope says which zone it used and why (`tzFrom`), and the as-of line names the zone,
// so a wrong one is visible.

import type { EngineCtx } from "../ctx.js";
import { putSettings } from "../settings.js";
import { zoneOr } from "../query/dates.js";

export type ZoneFrom = "request" | "saved" | "computer" | "server";

export function validZone(tz: string | null | undefined): string | null {
  if (!tz) return null;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return null; }
}

/** A local install runs on the person's own computer; hosted Searchable does not know their zone from its own. */
export const isLocalInstall = () => process.env.SEARCHABLE_HOSTED !== "1";

export async function resolveZone(ctx: EngineCtx, userId: string, tz?: string | null): Promise<{ tz: string; from: ZoneFrom }> {
  const asked = validZone(tz);
  if (asked) return { tz: asked, from: "request" };
  const saved = validZone((await ctx.settingsFor(userId)).timeZone ?? null);
  if (saved) return { tz: saved, from: "saved" };
  const machine = zoneOr(null);
  if (isLocalInstall()) {
    await saveZoneIfUnset(ctx, userId, machine).catch(() => {});
    return { tz: machine, from: "computer" };
  }
  return { tz: machine, from: "server" };
}

export async function readerZone(ctx: EngineCtx, userId: string, tz?: string | null): Promise<string> {
  return (await resolveZone(ctx, userId, tz)).tz;
}

/** The browser's zone becomes the person's (they moved, or first use): MCP and CLI answers follow it. */
export async function rememberZone(ctx: EngineCtx, userId: string, tz: string | null | undefined): Promise<void> {
  const z = validZone(tz);
  if (!z) return;
  const cur = await ctx.settingsFor(userId);
  if (cur.timeZone === z) return;
  await putSettings(ctx.db, userId, { timeZone: z });
}

/** At sign-in and first use on a local install: this computer's zone, unless the person already has one. */
export async function saveZoneIfUnset(ctx: EngineCtx, userId: string, tz: string | null | undefined): Promise<void> {
  const z = validZone(tz);
  if (!z) return;
  const cur = await ctx.settingsFor(userId);
  if (validZone(cur.timeZone ?? null)) return;
  await putSettings(ctx.db, userId, { timeZone: z });
}

/** " (Asia/Qatar, your zone)": which zone and why, for the as-of line. */
export function zoneNote(tz: string, from: ZoneFrom): string {
  const why = from === "request" ? "as asked" : from === "saved" ? "your zone" : from === "computer" ? "this computer's zone" : "the server's zone, send tz for yours";
  return ` (${tz}, ${why})`;
}

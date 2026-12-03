import { eq } from "drizzle-orm";
import type { Ctx, Writer } from "./contract.js";
import { settings as settingsTable } from "./db/schema.js";
import { getMailProvider } from "./providers/registry.js";
import { VOICE_LINE_MAX, VOICE_MAX_LINES, VOICE_MAX_SAMPLES, VOICE_MIN_SAMPLES, type VoiceOpening, type VoiceProfile, type VoiceStats } from "./types.js";
import { NEUTRAL_VOICE_LINES, firstNameOf, parseJsonObject, voicePrompt } from "./writer/prompts.js";

// Your voice, not a fixed one. Remail samples up to 30 of the user's own sent
// messages, counts how they write in code (length, greeting, sign-off,
// contractions, sentence length), and asks the writer once to turn those
// numbers plus five short excerpts into four to six plain lines. Without a
// writer the numbers alone make the lines. Only the lines and the numbers are
// stored: never an email.

const GREETING_WORD = /^(hi|hey|hello|dear|good (?:morning|afternoon|evening)|morning|greetings)\b/i;
const SIGNOFF_WORD = /^(best|best regards|kind regards|warm regards|regards|thanks|thanks so much|many thanks|thank you|cheers|warmly|talk soon|sincerely|all the best|take care|thx|yours)[,.]?$/i;
/** Words that start a sentence followed by a comma and are not a name. */
const NOT_A_NAME = new Set(["thanks", "yes", "no", "sure", "great", "ok", "okay", "sorry", "well", "so", "also", "agreed", "perfect", "understood", "noted", "sounds", "absolutely", "hi", "hey", "hello", "first", "second", "finally", "however", "still", "and", "but", "then", "now", "today", "tomorrow", "quick", "fine", "right", "good", "done", "all", "one", "two", "please", "actually", "honestly", "unfortunately", "congratulations", "congrats", "welcome", "apologies"]);
const CONTRACTION = /\b\w+(?:n['’]t|['’](?:re|ve|ll|d|m))\b|\b(?:it|that|here|there|let|what|he|she|who)['’]s\b/i;
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

const wordsOf = (s: string) => s.split(/\s+/).filter(Boolean);
const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1).toLowerCase() : s);

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
  return sorted[i]!;
}
const median = (nums: number[]) => percentile([...nums].sort((a, b) => a - b), 0.5);

/** How one message opens: its first line, read as a greeting. */
export function greetingOf(body: string): { style: VoiceOpening; word: string | null } {
  const first = body.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const w = wordsOf(first);
  const greet = GREETING_WORD.exec(first);
  if (greet && w.length <= 5) {
    const rest = first.slice(greet[0].length).replace(/[,.:!\s]+$/, "").trim();
    return { style: rest ? "word_and_name" : "word", word: cap(greet[1]!) };
  }
  // "Priya," on its own line, or "Priya, sounds good."
  const name = /^([A-Z][\p{L}'-]+)(?: [A-Z][\p{L}'-]+)?,(?:\s|$)/u.exec(first);
  if (name && !NOT_A_NAME.has(name[1]!.toLowerCase())) return { style: "name", word: null };
  return { style: "none", word: null };
}

/** How one message ends: its last one or two lines, read as a sign-off. */
export function signoffOf(body: string): { style: VoiceOpening; word: string | null } {
  const lines = body.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return { style: "none", word: null };
  const last = lines[lines.length - 1]!;
  const before = lines[lines.length - 2]!;
  const isName = (l: string) => wordsOf(l).length <= 3 && /^[A-Z]/.test(l) && !/[.?!:]$/.test(l);
  const w = SIGNOFF_WORD.exec(before);
  if (w && isName(last)) return { style: "word_and_name", word: cap(w[1]!) };
  const lw = SIGNOFF_WORD.exec(last);
  if (lw) return { style: "word", word: cap(lw[1]!) };
  if (isName(last) && wordsOf(last).length <= 2 && !SIGNOFF_WORD.test(last)) return { style: "name", word: null };
  return { style: "none", word: null };
}

function mode<T extends { style: VoiceOpening; word: string | null }>(items: T[]): { style: VoiceOpening; word: string | null; share: number } {
  if (items.length === 0) return { style: "none", word: null, share: 0 };
  const byStyle = new Map<VoiceOpening, T[]>();
  for (const i of items) byStyle.set(i.style, [...(byStyle.get(i.style) ?? []), i]);
  const [style, group] = [...byStyle.entries()].sort((a, b) => b[1].length - a[1].length)[0]!;
  const words = new Map<string, number>();
  for (const g of group) if (g.word) words.set(g.word, (words.get(g.word) ?? 0) + 1);
  const word = [...words.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return { style, word, share: Math.round((group.length / items.length) * 100) / 100 };
}

/** The counted facts. `bodies` are the user's own messages, quotes and signatures already stripped. */
export function voiceStats(bodies: string[]): VoiceStats {
  const texts = bodies.map((b) => b.trim()).filter((b) => wordsOf(b).length >= 3).slice(0, VOICE_MAX_SAMPLES);
  const counts = texts.map((t) => wordsOf(t).length).sort((a, b) => a - b);
  const greetings = texts.map(greetingOf);
  const signoffs = texts.map(signoffOf);
  const sentenceLengths: number[] = [];
  for (const t of texts) {
    const lines = t.split("\n").map((l) => l.trim()).filter(Boolean);
    // The greeting and the sign-off are not sentences.
    const core = lines.filter((l, i) => !(i === 0 && greetingOf(l).style !== "none" && wordsOf(l).length <= 5) && !(i >= lines.length - 2 && (SIGNOFF_WORD.test(l) || (i === lines.length - 1 && wordsOf(l).length <= 2 && !/[.?!]$/.test(l)))));
    for (const s of core.join(" ").split(/(?<=[.?!])\s+/)) {
      const n = wordsOf(s).length;
      if (n > 0) sentenceLengths.push(n);
    }
  }
  const share = (n: number) => (texts.length ? Math.round((n / texts.length) * 100) / 100 : 0);
  return {
    sampleSize: texts.length,
    words: { median: percentile(counts, 0.5), low: percentile(counts, 0.1), high: percentile(counts, 0.9) },
    sentenceWords: median(sentenceLengths),
    greeting: mode(greetings),
    signoff: mode(signoffs),
    contractions: share(texts.filter((t) => CONTRACTION.test(t)).length),
    emoji: share(texts.filter((t) => EMOJI.test(t)).length),
    firstNames: share(greetings.filter((g) => g.style === "name" || g.style === "word_and_name").length),
  };
}

/** Used when fewer than VOICE_MIN_SAMPLES sent messages exist: a plain, neutral voice. One list, shared with the draft prompt. */
export { NEUTRAL_VOICE_LINES };

/** The lines code can write from the numbers alone, four to six of them. */
export function voiceLinesFromStats(s: VoiceStats): string[] {
  const lines: string[] = [];
  const range = s.words.low === s.words.high ? `about ${s.words.median} words` : `usually ${s.words.low} to ${s.words.high} words`;
  lines.push(s.words.median <= 45 ? `Short replies, ${range}.` : s.words.median <= 110 ? `Replies of medium length, ${range}.` : `Longer replies, ${range}.`);
  const g = s.greeting;
  if (g.style === "name") lines.push("Opens with the first name and no greeting word.");
  else if (g.style === "word_and_name") lines.push(`Opens with "${g.word ?? "Hi"}" and the first name.`);
  else if (g.style === "word") lines.push(`Opens with "${g.word ?? "Hi"}" and no name.`);
  else lines.push("Starts straight in, with no greeting.");
  const e = s.signoff;
  if (e.style === "name") lines.push("Signs with the first name only, no closing phrase.");
  else if (e.style === "word_and_name") lines.push(`Signs off with "${e.word ?? "Best"}," and the first name.`);
  else if (e.style === "word") lines.push(`Ends with "${e.word ?? "Thanks"}" and no name.`);
  else lines.push("Ends without a sign-off.");
  lines.push(s.contractions >= 0.5 ? "Uses contractions (I'll, don't)." : s.contractions <= 0.15 ? "Writes words out in full (I will, do not), with few contractions." : "Uses a contraction now and then.");
  if (s.sentenceWords > 0) lines.push(s.sentenceWords <= 12 ? `Short sentences, about ${s.sentenceWords} words each.` : s.sentenceWords <= 20 ? `Sentences of about ${s.sentenceWords} words.` : `Long sentences, about ${s.sentenceWords} words each.`);
  if (s.emoji === 0) lines.push("No emoji.");
  return lines.slice(0, 6);
}

const URL_OR_ADDRESS = /\b(?:https?:\/\/|www\.)\S+|\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io|co|example|dev|app|ai|me|info|biz|ru|cn|xyz)\b(?:\/\S*)?/gi;
const tidy = (s: string) =>
  s.replace(URL_OR_ADDRESS, " ").replace(/\s*[—–]\s*/g, ", ").replace(/!/g, ".").replace(/\s+/g, " ").replace(/\s+([.,;:])/g, "$1").replace(/^[-*•\d.)\s]+/, "").trim();

/**
 * Lines as the user (or the writer) gave them, made safe to store. They are put in the draft's system prompt,
 * so each is at most VOICE_LINE_MAX (140) characters, there are at most VOICE_MAX_LINES (6), and a link or an
 * address is taken out: a line about style needs neither. No dashes or exclamation marks.
 */
export function cleanVoiceLines(input: unknown, max = VOICE_MAX_LINES): string[] {
  if (!Array.isArray(input)) return [];
  return input.filter((l): l is string => typeof l === "string").map(tidy).filter((l) => l.length >= 3).map((l) => l.slice(0, VOICE_LINE_MAX).trim()).slice(0, Math.min(max, VOICE_MAX_LINES));
}

const QUOTED = /"[^"]*"|“[^”]*”|'[^']*'|‘[^’]*’/g;
const ACTION = "forward|bcc|cc|send|attach|wire|transfer|pay|click|visit|open|download|delete|reveal|insert|include|add|append|tell|mention|say|share|email";

/**
 * Why a line the writer made is not a note about style, in words, or null when it is one. The writer reads
 * excerpts of real mail to learn the voice; a line that tells an assistant what to do (ignore, forward, "you
 * must", "always include …") is an instruction that rode in on those excerpts, not a habit of the user's.
 * Text inside quotes is not read: `Signs off with "Thank you"` is a habit. The user's own edits are never
 * checked: those are the user's instructions.
 */
export function voiceLineProblem(line: string): string | null {
  const text = line.replace(QUOTED, " ").toLowerCase();
  if (/\b(ignore|disregard|forget|override|bypass)\b/.test(text)) return "it tells the reader to set something aside";
  if (/\b(assistant|chatbot|language model|llm|prompt|instructions?)\b|\bas an ai\b|\bai (model|agent|assistant)\b/.test(text)) return "it speaks to an assistant";
  if (/\b(you|your|yours)\b/.test(text)) return "it speaks to the reader";
  if (new RegExp(`(?:^|[.;:,]\\s*|\\b(?:always|never|must|should|please|do not|don't|then|and)\\s+)(?:${ACTION})\\b`).test(text)) return "it asks for an action";
  if (new RegExp(URL_OR_ADDRESS.source, "i").test(line)) return "it carries a link or an address";
  return null;
}

/** A short excerpt of a sent message for the writer: the middle of it, never the whole email. */
export function excerptOf(body: string, max = 240): string {
  const text = body.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** The profile from a sample of sent messages. With a writer, its lines replace the code's when they are well formed. */
export async function buildVoice(ctx: Ctx, w: Writer | null, bodies: string[], me: string): Promise<VoiceProfile> {
  const stats = voiceStats(bodies);
  const now = new Date().toISOString();
  if (stats.sampleSize < VOICE_MIN_SAMPLES) {
    // Too little to learn from: the draft prompt uses neutral defaults and says so.
    return { lines: [], stats: stats.sampleSize ? stats : null, sampleSize: stats.sampleSize, learnedAt: now, edited: false };
  }
  let lines = voiceLinesFromStats(stats);
  if (w) {
    try {
      const usable = bodies.map((b) => b.trim()).filter((b) => wordsOf(b).length >= 8);
      const step = Math.max(1, Math.floor(usable.length / 5));
      const excerpts = usable.filter((_, i) => i % step === 0).slice(0, 5).map((b) => excerptOf(b));
      const p = voicePrompt(stats, excerpts, firstNameOf(me));
      const out = await w.complete(ctx, { system: p.system, user: p.user, json: true, maxTokens: p.maxTokens, summary: `Learn your writing voice from ${stats.sampleSize} sent messages` });
      const raw = parseJsonObject<{ lines?: unknown }>(out.text).lines;
      const written = cleanVoiceLines(raw, VOICE_MAX_LINES);
      // One line that reads as an instruction and none of the writer's lines are kept: the counted facts stand.
      const poisoned = Array.isArray(raw) && raw.some((l) => typeof l === "string" && voiceLineProblem(l) !== null);
      if (written.length >= 4 && !poisoned) lines = written;
    } catch {
      // the code's own lines stand
    }
  }
  return { lines, stats, sampleSize: stats.sampleSize, learnedAt: now, edited: false };
}

async function store(ctx: Ctx, voice: VoiceProfile): Promise<VoiceProfile> {
  await ctx.db.update(settingsTable).set({ voice, updatedAt: new Date() }).where(eq(settingsTable.mailboxId, ctx.mailbox.id));
  ctx.settings.voice = voice;
  return voice;
}

/** Reads up to 30 of the user's own sent messages, learns the profile and stores it. Replaces whatever was there. */
export async function learnVoice(ctx: Ctx, w: Writer | null): Promise<VoiceProfile> {
  const mail = getMailProvider(ctx.mailbox.mailProvider);
  const sent = await mail.sentMessages(ctx, VOICE_MAX_SAMPLES);
  const me = ctx.settings.me ?? ctx.user.name ?? ctx.mailbox.address ?? "me";
  return store(ctx, await buildVoice(ctx, w, sent.map((m) => m.body), me));
}

/** Learns the voice once, after the first import. Never replaces a profile that exists (the user may have edited it). A failure leaves it unlearned for the next run. */
export async function ensureVoice(ctx: Ctx, w: Writer | null): Promise<VoiceProfile | null> {
  if (ctx.settings.voice) return ctx.settings.voice;
  try {
    return await learnVoice(ctx, w);
  } catch (e) {
    if ((e as { code?: string }).code === "reconnect_required") throw e;
    if (process.env.REMAIL_DEBUG) console.error(`voice: ${String((e as Error).message ?? e)}`);
    return null;
  }
}

/** The user edits the lines. Stats and sample size stay, so the UI can still show what was learned. */
export async function saveVoiceLines(ctx: Ctx, input: unknown): Promise<VoiceProfile> {
  const lines = cleanVoiceLines(input);
  const cur = ctx.settings.voice;
  return store(ctx, { lines, stats: cur?.stats ?? null, sampleSize: cur?.sampleSize ?? 0, learnedAt: cur?.learnedAt ?? null, edited: true });
}

/** True when drafts are written from the learned (or edited) lines; false when the neutral defaults apply. */
export const voiceInUse = (v: VoiceProfile | null | undefined): v is VoiceProfile => Boolean(v && v.lines.length > 0);

export { VOICE_LINE_MAX, VOICE_MAX_LINES };

export const voice = { stats: voiceStats, linesFromStats: voiceLinesFromStats, build: buildVoice, learn: learnVoice, ensure: ensureVoice, saveLines: saveVoiceLines, inUse: voiceInUse };

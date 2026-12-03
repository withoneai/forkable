import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { UnsubscribeMethod } from "./api-types.js";
import { markDone } from "./closing.js";
import type { Ctx } from "./contract.js";
import { judgments as judgmentsTable, messages as messagesTable, senders as sendersTable, threadState as threadStateTable, threads as threadsTable, vips as vipsTable } from "./db/schema.js";
import { everWroteTo, vipMatch } from "./facts.js";
import { LIST_UNSUBSCRIBE_LABEL } from "./fixtures.js";
import { ledger } from "./ledger.js";
import { getMailProvider } from "./providers/registry.js";
import { effectiveThresholds, loadPolicy } from "./policy.js";
import { isTeamAddress, sync } from "./sync.js";
import { DEFAULT_THRESHOLDS } from "./types.js";

// Unsubscribe, the way the mail standards say: a List-Unsubscribe header
// names where to go, and List-Unsubscribe-Post says a single POST is enough
// (RFC 8058). Remail sends that POST itself only to an https URL on a public
// host name. Otherwise it prepares a mailto draft the user sends, or hands
// back the https link for the user to open. It never follows an http link
// or a link on an IP address, and it never sends mail.

export const UNSUBSCRIBED_REASON = "Unsubscribed";

export interface UnsubscribeOptions {
  /** An https URL that takes the RFC 8058 one-click POST, and is safe for the server to call. */
  oneClick: string | null;
  mailto: { to: string; subject: string; body: string } | null;
  /** An https URL for the user to open themselves. */
  link: string | null;
}

/** Why the server must not call this URL, in words, or null when it may. Scheme, credentials, IP literals, local names and odd ports. */
export function unsubscribeUrlProblem(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return "it is not a URL";
  }
  if (url.length > 2000) return "it is too long";
  if (u.protocol !== "https:") return "it is not https";
  if (u.username || u.password) return "it carries a user name or a password";
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  // new URL() already turns 2130706433 and 0x7f.1 into dotted IPv4, and keeps IPv6 in brackets.
  if (isIP(host) || host.startsWith("[")) return "it is on an IP address";
  if (!host.includes(".") || host === "localhost" || /\.(localhost|local|internal|intranet|lan|home|corp|test|invalid|onion)$/.test(host) || host.endsWith(".home.arpa")) return "it is not a public host name";
  if (u.port && u.port !== "443") return "it uses an unusual port";
  return null;
}

/** True for an address the server must never call: loopback, private, link-local, carrier NAT, multicast, unspecified, and their IPv6 forms. */
export function isPrivateAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) {
    const [a = 0, b = 0] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (kind === 6) {
    const x = address.toLowerCase();
    // An IPv4 address mapped into IPv6 reaches that IPv4 host, however it is written: ::ffff:10.0.0.1, ::ffff:a00:1, 0:0:0:0:0:ffff:a00:1.
    const mapped = /^(?:::|(?:0+:){5})ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(x);
    if (mapped) {
      const hi = parseInt(mapped[2] ?? "0", 16);
      const lo = parseInt(mapped[3] ?? "0", 16);
      return isPrivateAddress(mapped[1] ?? `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return x === "::" || x === "::1" || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || x.startsWith("ff") || x.startsWith("64:ff9b:") || x.startsWith("2001:db8:");
  }
  return true; // not an address at all
}

/** Reads the two headers. Only https and mailto entries count; an http entry is ignored as if it were not there. */
export function parseListUnsubscribe(header: string | null | undefined, post?: string | null): UnsubscribeOptions {
  const out: UnsubscribeOptions = { oneClick: null, mailto: null, link: null };
  const entries = [...(header ?? "").matchAll(/<([^<>]+)>/g)].map((m) => m[1]!.trim()).filter(Boolean);
  for (const e of entries) {
    if (/^mailto:/i.test(e)) {
      if (out.mailto) continue;
      const [addr = "", query = ""] = e.slice(7).split("?");
      let to = "";
      try {
        to = decodeURIComponent(addr).trim().toLowerCase();
      } catch {
        continue;
      }
      if (!/^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']+$/.test(to)) continue;
      const params = new URLSearchParams(query);
      const one = (s: string | null, max: number) => (s ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
      out.mailto = { to, subject: one(params.get("subject"), 200) || "unsubscribe", body: one(params.get("body"), 1000) || "Please unsubscribe me from this list." };
    } else if (!out.link && unsubscribeUrlProblem(e) === null) {
      out.link = new URL(e).toString();
    }
  }
  if (out.link && /List-Unsubscribe\s*=\s*One-Click/i.test(post ?? "")) out.oneClick = out.link;
  return out;
}

/** The best way this sender offers, without doing anything: one click, else a mailto draft, else a link, else null. */
export function unsubscribeMethodOf(header: string | null | undefined, post?: string | null): UnsubscribeMethod | null {
  const o = parseListUnsubscribe(header, post);
  return o.oneClick ? "one_click" : o.mailto ? "mailto" : o.link ? "link" : null;
}

export interface UnsubscribeIo {
  /** The HTTP client for the one-click POST. Tests pass their own; nothing else in Remail calls an address taken from an email. */
  fetch?: (url: string, init: RequestInit) => Promise<{ status: number }>;
  /** Resolves a host name to its addresses, so a name that points inside a private network is refused. */
  resolve?: (host: string) => Promise<string[]>;
}

/** The RFC 8058 POST. Refuses again here, at the last moment: the URL check, then every address the name resolves to. Redirects are not followed. */
export async function oneClickPost(url: string, io: UnsubscribeIo = {}): Promise<{ ok: boolean; status: number; note: string | null }> {
  const problem = unsubscribeUrlProblem(url);
  if (problem) return { ok: false, status: 0, note: `not called: ${problem}` };
  const host = new URL(url).hostname;
  try {
    const addresses = await (io.resolve ?? (async (h: string) => (await dnsLookup(h, { all: true })).map((a) => a.address)))(host);
    if (addresses.length === 0 || addresses.some(isPrivateAddress)) return { ok: false, status: 0, note: "not called: the host name does not resolve to a public address" };
    const doFetch = io.fetch ?? ((u: string, init: RequestInit) => fetch(u, init));
    const res = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "Remail (one-click unsubscribe, RFC 8058)" },
      body: "List-Unsubscribe=One-Click",
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(8000),
    });
    const ok = res.status >= 200 && res.status < 300;
    return { ok, status: res.status, note: ok ? null : res.status >= 300 && res.status < 400 ? "the sender answered with a redirect, which Remail does not follow" : `the sender answered ${res.status}` };
  } catch (e) {
    return { ok: false, status: 0, note: `the request failed: ${String((e as Error).message ?? e).slice(0, 120)}` };
  }
}

export interface UnsubscribeResult {
  method: UnsubscribeMethod | "none";
  /** True when something was done or prepared. With "none" nothing changed. */
  ok: boolean;
  /** What happened, in words, ready to show. */
  message: string;
  /** "link": the https page to open. */
  url: string | null;
  /** "mailto": the id of the draft waiting in the mailbox's Drafts, and who it goes to. */
  draftId: string | null;
  to: string | null;
  /** Who was unsubscribed from: the display name of the thread's latest inbound message ("" when the sender wrote under none) and the address. Both "" when the thread has no sender. */
  sender: { name: string; email: string };
  /** The request was made but the sender was left alone (a VIP, a teammate, someone the user has written to): not screened out, the thread not closed. */
  senderKept: boolean;
}

/**
 * Unsubscribe is for mail a list or a system sent. A message Remail judged a newsletter, or automated at or over
 * its line, qualifies; a person's mail does not, whatever header it carries (people write through mailing
 * tools), and neither does quarantined mail (Remail never calls a link from it) or mail not judged yet.
 */
export function unsubscribable(j: { kind: string | null; automated: number | null; screen: "pass" | "strip" | "quarantine" | null }, automatedLine: number): boolean {
  if (j.screen === null || j.screen === "quarantine") return false;
  return j.kind === "newsletter" || (j.automated !== null && j.automated >= automatedLine);
}

/** A stored "automated" judgment as the probability of yes. A yes/no judgment stores the probability of the answer it gave; the probability of "yes" is in `probabilities.true`. */
const automatedOf = (row: { answer: string; probability: number; probabilities: Record<string, number> | null } | undefined): number | null =>
  !row ? null : typeof row.probabilities?.true === "number" ? row.probabilities.true : row.answer === "Yes" ? row.probability : 1 - row.probability;

/** Whether the thread's latest inbound message was judged a newsletter or automated (see `unsubscribable`). */
export async function unsubscribeAllowed(ctx: Ctx, threadDbId: string, messageDbId: string): Promise<boolean> {
  const [st] = await ctx.db.select({ kind: threadStateTable.kind, screen: threadStateTable.screen }).from(threadStateTable).where(eq(threadStateTable.threadId, threadDbId)).limit(1);
  if (!st) return false;
  const [row] = await ctx.db.select({ answer: judgmentsTable.answer, probability: judgmentsTable.probability, probabilities: judgmentsTable.probabilities }).from(judgmentsTable).where(and(eq(judgmentsTable.messageId, messageDbId), eq(judgmentsTable.question, "automated"))).limit(1);
  const line = effectiveThresholds(loadPolicy(ctx.env.ROOT), { ...DEFAULT_THRESHOLDS, ...(ctx.settings.thresholds ?? {}) }).automated;
  return unsubscribable({ kind: st.kind, automated: automatedOf(row), screen: st.screen }, line);
}

/** How many of a sender's other open threads an unsubscribe answer lists. */
export const UNSUBSCRIBE_OTHER_MAX = 50;

/**
 * `UnsubscribeResponse.otherThreadIds`: of the rows the Other lane lists, the ones whose latest inbound message
 * is from the sender, newest first, at most `max`. The thread just unsubscribed from and pinned threads are
 * left out (a pinned thread is never swept). Pure: `rows` is what POST /lanes/other/done would act on.
 */
export function otherThreadsOfSender(rows: { threadId: string; pinned: boolean; lastMessageAt: string; from: { email: string } }[], senderEmail: string, exceptThreadId: string, max = UNSUBSCRIBE_OTHER_MAX): string[] {
  const sender = senderEmail.trim().toLowerCase();
  if (!sender) return [];
  return rows
    .filter((r) => r.threadId !== exceptThreadId && !r.pinned && r.from.email.toLowerCase() === sender)
    .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt))
    .slice(0, Math.max(0, max))
    .map((r) => r.threadId);
}

/** One thread of the inbox list, as `unsubscribableThreads` needs it: its state and its latest inbound message. */
export interface UnsubscribeListInput {
  threadId: string;
  kind: string | null;
  screen: "pass" | "strip" | "quarantine" | null;
  latest: { id: string; isFromMe: boolean; fromEmail: string; labelIds: string[]; listUnsubscribe: string | null; listUnsubscribePost: string | null } | null;
}

/**
 * The pure rule behind `InboxRow.canUnsubscribe`: the thread view's own answer (`unsubscribeHint` on mail that
 * `unsubscribable` allows), and not from a sender the user has already unsubscribed from. `automated` is the
 * probability the latest inbound message was judged automated, or null when it was not judged.
 */
export function canUnsubscribeRow(row: UnsubscribeListInput, automated: number | null, automatedLine: number, alreadyUnsubscribed: boolean): boolean {
  if (!row.latest || row.latest.isFromMe || alreadyUnsubscribed) return false;
  return unsubscribeHint(row.latest, unsubscribable({ kind: row.kind, automated, screen: row.screen }, automatedLine)).available;
}

/**
 * For the inbox list: which of these threads the list can offer Unsubscribe on, without opening them. Two
 * queries for the whole list (the judgments, the senders already unsubscribed from), nothing called.
 */
export async function unsubscribableThreads(db: Ctx["db"], mailboxId: string, root: string, thresholds: Partial<typeof DEFAULT_THRESHOLDS> | null | undefined, rows: UnsubscribeListInput[]): Promise<Set<string>> {
  const out = new Set<string>();
  // Only rows that carry a way to unsubscribe are worth a look.
  const maybe = rows.filter((r) => r.latest && !r.latest.isFromMe && unsubscribeHint(r.latest, true).available);
  if (maybe.length === 0) return out;
  const line = effectiveThresholds(loadPolicy(root), { ...DEFAULT_THRESHOLDS, ...(thresholds ?? {}) }).automated;
  const [judged, gone] = await Promise.all([
    db.select({ messageId: judgmentsTable.messageId, answer: judgmentsTable.answer, probability: judgmentsTable.probability, probabilities: judgmentsTable.probabilities }).from(judgmentsTable)
      .where(and(inArray(judgmentsTable.messageId, maybe.map((r) => r.latest!.id)), eq(judgmentsTable.question, "automated"))),
    db.select({ email: sendersTable.email }).from(sendersTable).where(and(eq(sendersTable.mailboxId, mailboxId), eq(sendersTable.status, "screened_out"), isNotNull(sendersTable.unsubscribedAt))),
  ]);
  const byMessage = new Map(judged.map((j) => [j.messageId, j]));
  const unsubscribed = new Set(gone.map((g) => g.email.toLowerCase()));
  for (const r of maybe) {
    if (canUnsubscribeRow(r, automatedOf(byMessage.get(r.latest!.id)), line, unsubscribed.has(r.latest!.fromEmail.toLowerCase()))) out.add(r.threadId);
  }
  return out;
}

/**
 * Why this sender must never be screened out by an unsubscribe, in words, or null. A VIP (by address or
 * domain, or the thread's VIP), someone on the user's team, anyone the user has written to. Their list can be
 * left; they cannot be lost.
 */
export async function keepSenderReason(ctx: Ctx, threadDbId: string, sender: string): Promise<string | null> {
  const email = sender.toLowerCase();
  const vips = await ctx.db.select().from(vipsTable).where(eq(vipsTable.mailboxId, ctx.mailbox.id));
  const [st] = await ctx.db.select({ vipId: threadStateTable.vipId }).from(threadStateTable).where(eq(threadStateTable.threadId, threadDbId)).limit(1);
  if (vipMatch(email, vips) || st?.vipId) return "they are on your VIP list";
  if (isTeamAddress(ctx, email)) return "they are on your team";
  const [row] = await ctx.db.select({ wrote: sendersTable.iWroteToThem }).from(sendersTable).where(and(eq(sendersTable.mailboxId, ctx.mailbox.id), eq(sendersTable.email, email))).limit(1);
  if (row?.wrote || (await everWroteTo(ctx.db, ctx.mailbox.id, email))) return "you have written to them";
  return null;
}

/**
 * Unsubscribes from the sender of a thread's latest inbound message. One
 * click when the sender offers it over https, else a mailto draft for the
 * user to send, else the https link for the user to open. After any of the
 * three the sender is screened out and the thread is done ("Unsubscribed").
 * When the sender offers nothing usable, nothing changes.
 *
 * Two limits. It is only allowed on mail judged a newsletter or automated
 * (`unsubscribeAllowed`): on anything else nothing is called and nothing
 * changes. And it never screens out a person who matters (`keepSenderReason`:
 * a VIP, a teammate, anyone the user has written to): for them the request is
 * made and that is all. The sender stays, and the thread is left as it was.
 */
export async function unsubscribeThread(ctx: Ctx, threadDbId: string, io: UnsubscribeIo = {}): Promise<UnsubscribeResult> {
  const [thread] = await ctx.db.select().from(threadsTable).where(and(eq(threadsTable.id, threadDbId), eq(threadsTable.mailboxId, ctx.mailbox.id))).limit(1);
  const [msg] = thread
    ? await ctx.db.select().from(messagesTable).where(and(eq(messagesTable.threadId, threadDbId), eq(messagesTable.isFromMe, false))).orderBy(desc(messagesTable.date)).limit(1)
    : [];
  if (!thread || !msg) return { method: "none", ok: false, message: "There is no sender on this thread to unsubscribe from.", url: null, draftId: null, to: null, sender: { name: "", email: "" }, senderKept: false };
  const sender = msg.fromEmail;
  /** Who the answer names: the display name the sender wrote under ("" when there is none) and the address. */
  const who = { name: (msg.fromName ?? "").trim(), email: sender };
  /** What a sentence calls them: the name when there is one, else the address. */
  const called = who.name || who.email;
  const none = (message: string): UnsubscribeResult => ({ method: "none", ok: false, message, url: null, draftId: null, to: null, sender: who, senderKept: false });
  const mail = getMailProvider(ctx.mailbox.mailProvider);
  // Before anything is read or called: this is only for mail a list or a system sent.
  if (!(await unsubscribeAllowed(ctx, threadDbId, msg.id))) return none("Remail only unsubscribes from newsletters and automated mail. This one does not read as either, so nothing was changed.");

  // The sync action does not return headers, so they are read once, when the user asks.
  let header = msg.listUnsubscribe;
  let post = msg.listUnsubscribePost;
  if (!header && ctx.mailbox.source === "live") {
    const read = await mail.unsubscribeHeaders(ctx, thread.gmailId, msg.gmailId);
    header = read?.listUnsubscribe ?? null;
    post = read?.listUnsubscribePost ?? null;
    if (header) await ctx.db.update(messagesTable).set({ listUnsubscribe: header.slice(0, 4000), listUnsubscribePost: post?.slice(0, 200) ?? null }).where(eq(messagesTable.id, msg.id));
  }
  const options = parseListUnsubscribe(header, post);
  if (!options.oneClick && !options.mailto && !options.link) {
    return none(header ? "This sender only offers an unsubscribe link that is not safe to use. Nothing was changed." : "This sender does not say how to unsubscribe. You can screen them out instead.");
  }

  let result: UnsubscribeResult | null = null;
  if (options.oneClick) {
    const u = new URL(options.oneClick);
    const started = Date.now();
    // The sample never touches the network: the click is replayed as a success.
    const res = ctx.mailbox.source === "sample" ? { ok: true, status: 200, note: null } : await oneClickPost(options.oneClick, io);
    const row = await ledger.record(ctx.db, {
      mailboxId: ctx.mailbox.id, userId: ctx.user.id, platform: "unsubscribe", action: "one-click", method: "POST",
      path: `https://${u.host}${u.pathname}`, // never the query: it can carry a token
      mode: ctx.mailbox.source === "sample" ? "fixture" : "local", level: "write", status: res.status, ok: res.ok, blockedByGrant: false, refusal: null, engine: null, model: null,
      ms: Date.now() - started, summary: `One-click unsubscribe from ${sender}, because you asked`, note: res.note,
    });
    try {
      ctx.emit({ type: "ledger", row });
    } catch {
      // a closed stream never fails the work
    }
    if (res.ok) result = { method: "one_click", ok: true, message: `Unsubscribed from ${called}.`, url: null, draftId: null, to: null, sender: who, senderKept: false };
  }
  if (!result && options.mailto) {
    const d = await mail.createDraft(ctx, { to: [options.mailto.to], subject: options.mailto.subject, body: options.mailto.body });
    result = { method: "mailto", ok: true, message: `A draft to ${options.mailto.to} is in your Drafts. Send it to unsubscribe from ${called}.`, url: null, draftId: d.gmailDraftId, to: options.mailto.to, sender: who, senderKept: false };
  }
  if (!result && options.link) {
    result = { method: "link", ok: true, message: `Open the link to unsubscribe from ${called}.`, url: options.link, draftId: null, to: null, sender: who, senderKept: false };
  }
  if (!result) return none("The sender's unsubscribe link did not work. Nothing was changed.");

  // A person who matters is never lost to an unsubscribe: the request stands, the sender and the thread are left alone.
  const keep = await keepSenderReason(ctx, threadDbId, sender);
  if (keep) return { ...result, senderKept: true, message: `${result.message} Their other mail still reaches you, because ${keep}.` };

  // Either way their mail stops reaching the lanes: the sender is screened out and this thread is done. When
  // it happened is kept on the sender, so the sender rules can list "unsubscribed" and let the sender back in.
  const now = new Date();
  await ctx.db
    .insert(sendersTable)
    .values({ mailboxId: ctx.mailbox.id, email: sender, name: msg.fromName, status: "screened_out", unsubscribedAt: now })
    .onConflictDoUpdate({ target: [sendersTable.mailboxId, sendersTable.email], set: { status: "screened_out", unsubscribedAt: now } });
  await sync.redecide(ctx, { sender });
  await markDone(ctx, threadDbId, { reason: UNSUBSCRIBED_REASON });
  return result;
}

/**
 * What the thread view shows before anything is done: whether the latest message can be unsubscribed from, and
 * how when the headers are already known. `allowed` is `unsubscribeAllowed`: false (a person's mail, quarantined
 * mail, mail not judged yet) means it is not offered, whatever headers the message carries.
 */
export function unsubscribeHint(msg: { labelIds: string[]; listUnsubscribe: string | null; listUnsubscribePost: string | null } | null | undefined, allowed = true): { available: boolean; method: UnsubscribeMethod | null } {
  if (!msg || !allowed) return { available: false, method: null };
  const method = unsubscribeMethodOf(msg.listUnsubscribe, msg.listUnsubscribePost);
  return { available: method !== null || (!msg.listUnsubscribe && msg.labelIds.includes(LIST_UNSUBSCRIBE_LABEL)), method };
}

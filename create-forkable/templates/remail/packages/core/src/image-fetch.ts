// The server's fetch of a picture named in a mail. Mail is hostile, so every hop is checked the same way:
// http or https only, no login in the address, the host resolved ONCE and every answer public, and the connection
// pinned to those checked addresses, so a name cannot answer public to the check and private to the connection
// (DNS rebinding). Redirects are followed by hand, at most five, each one checked again. No cookies, no
// credentials, no Referer. 8 seconds and 10 MB at most. Only bytes that really are a picture come back.
// Node only (node:http); the Worker has no image route.

import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { join } from "node:path";
import { imageUrlProblem, isPublicAddress, sniffImage, type SniffedImage } from "./mail-images.js";

export interface ImageFetchIo {
  /** Stands in for DNS. Tests pass a fake one. */
  resolve?: (host: string) => Promise<string[]>;
  /**
   * Tests only: an extra yes for one host name and an address the public check refuses (the smoke's stub server on
   * 127.0.0.1 under a made-up name). Set in code when the app is built, never from a request or the environment.
   */
  allowAddress?: (host: string, address: string) => boolean;
  /** Overrides the limits; tests make them small. */
  timeoutMs?: number;
  maxBytes?: number;
}

export const IMAGE_FETCH_LIMITS = { redirects: 5, timeoutMs: 8_000, maxBytes: 10 * 1024 * 1024 } as const;

export type ImageFetchResult =
  | { ok: true; type: SniffedImage; bytes: Uint8Array; finalUrl: string }
  | { ok: false; reason: string; status?: number };

const systemResolve = async (host: string) => (await lookup(host, { all: true, verbatim: true }).catch(() => [])).map((a) => a.address);

/** A socket lookup that only ever answers with the checked addresses. */
function pinnedLookup(addrs: string[]): LookupFunction {
  const all = addrs.map((address) => ({ address, family: isIP(address) as 4 | 6 }));
  return ((_host: string, opts: { all?: boolean; family?: number | string } | number | undefined, cb: (...a: unknown[]) => void) => {
    const o = typeof opts === "object" && opts ? opts : {};
    const fam = typeof opts === "number" ? opts : o.family === "IPv4" ? 4 : o.family === "IPv6" ? 6 : Number(o.family ?? 0);
    const pick = fam === 4 || fam === 6 ? all.filter((a) => a.family === fam) : all;
    if (!pick.length) return cb(Object.assign(new Error("no pinned address"), { code: "ENOTFOUND" }));
    if (o.all) return cb(null, pick);
    cb(null, pick[0]!.address, pick[0]!.family);
  }) as unknown as LookupFunction;
}

/** Checks one hop: the address, then every address its host resolves to. Returns the addresses the request may use. */
export async function checkImageHop(url: string, io: ImageFetchIo = {}): Promise<{ url: URL; addrs: string[] } | { problem: string }> {
  const problem = imageUrlProblem(url);
  if (problem) return { problem };
  const u = new URL(url);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [host] : await (io.resolve ?? systemResolve)(host).catch(() => [] as string[]);
  if (!addrs.length) return { problem: "the host name does not resolve" };
  for (const a of addrs) {
    if (!isIP(a)) return { problem: "the host name does not resolve" };
    if (isPublicAddress(a)) continue;
    if (io.allowAddress?.(host.toLowerCase(), a)) continue;
    return { problem: "the host points inside a private network" };
  }
  return { url: u, addrs };
}

// Headers a browser sends when the person opens the address in a tab. Some hosts (Drive's uc?export=download)
// refuse image subresource requests and answer navigations, so the server asks the way a tab would.
const NAV_HEADERS: Record<string, string> = {
  "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Remail/1",
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  "accept-encoding": "identity",
  "upgrade-insecure-requests": "1",
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
};

interface Hop { status: number; location: string | null; contentLength: number | null; res: IncomingMessage }

function oneRequest(u: URL, addrs: string[], signal: AbortSignal): Promise<Hop> {
  const req = u.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise<Hop>((resolve, reject) => {
    // agent: false, so no connection (and nothing it learned) is shared with another request.
    const r = req(u, { method: "GET", headers: NAV_HEADERS, signal, lookup: pinnedLookup(addrs), agent: false }, (res) => {
      const loc = res.headers.location;
      const len = Number(res.headers["content-length"]);
      resolve({ status: res.statusCode ?? 0, location: typeof loc === "string" ? loc : null, contentLength: Number.isFinite(len) ? len : null, res });
    });
    r.on("error", reject);
    r.end();
  });
}

async function readCapped(res: IncomingMessage, maxBytes: number): Promise<Uint8Array | null> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const chunk of res as AsyncIterable<Buffer>) {
    n += chunk.length;
    if (n > maxBytes) { res.destroy(); return null; }
    parts.push(chunk);
  }
  return new Uint8Array(Buffer.concat(parts));
}

/** Fetches one picture with the guard on every hop. Never throws. */
export async function fetchMailImage(url: string, io: ImageFetchIo = {}): Promise<ImageFetchResult> {
  const maxBytes = io.maxBytes ?? IMAGE_FETCH_LIMITS.maxBytes;
  const signal = AbortSignal.timeout(io.timeoutMs ?? IMAGE_FETCH_LIMITS.timeoutMs);
  let current = url;
  try {
    for (let hop = 0; hop <= IMAGE_FETCH_LIMITS.redirects; hop++) {
      const checked = await checkImageHop(current, io);
      if ("problem" in checked) return { ok: false, reason: checked.problem };
      const h = await oneRequest(checked.url, checked.addrs, signal);
      if (h.status >= 300 && h.status < 400 && h.location) {
        h.res.destroy();
        let next: URL;
        try { next = new URL(h.location, checked.url); } catch { return { ok: false, reason: "a redirect to something that is not a URL", status: h.status }; }
        current = next.toString();
        continue;
      }
      if (h.status < 200 || h.status >= 300) { h.res.destroy(); return { ok: false, reason: `the host answered ${h.status}`, status: h.status }; }
      if (h.contentLength !== null && h.contentLength > maxBytes) { h.res.destroy(); return { ok: false, reason: "too large" }; }
      const bytes = await readCapped(h.res, maxBytes);
      if (!bytes) return { ok: false, reason: "too large" };
      const type = sniffImage(bytes);
      if (!type) return { ok: false, reason: "not an image" };
      return { ok: true, type, bytes, finalUrl: checked.url.toString() };
    }
    return { ok: false, reason: "too many redirects" };
  } catch (e) {
    const name = (e as Error)?.name;
    return { ok: false, reason: name === "TimeoutError" || name === "AbortError" ? "took too long" : "could not be reached" };
  }
}

// ---- Cache ------------------------------------------------------------------------------

/**
 * Pictures already fetched, on disk under `dir`, keyed by a hash of the address, so opening a thread again does not
 * fetch again. Failures are remembered in memory for a while. The whole folder stays under `maxBytes`: the oldest
 * files go first.
 */
export class ImageCache {
  private misses = new Map<string, number>();
  private size: number | null = null;
  constructor(private dir: string, private maxBytes = 200 * 1024 * 1024, private missMs = 10 * 60_000, private ttlMs = 7 * 24 * 3600_000) {}

  static key(url: string): string {
    return createHash("sha256").update(url).digest("hex");
  }

  async get(url: string): Promise<{ type: SniffedImage; bytes: Uint8Array } | "miss" | null> {
    const k = ImageCache.key(url);
    const until = this.misses.get(k);
    if (until && until > Date.now()) return "miss";
    if (until) this.misses.delete(k);
    try {
      const file = join(this.dir, `${k}.img`);
      const s = await stat(file);
      if (Date.now() - s.mtimeMs > this.ttlMs) return null;
      const buf = await readFile(file);
      const bytes = new Uint8Array(buf);
      const type = sniffImage(bytes);
      return type ? { type, bytes } : null;
    } catch {
      return null;
    }
  }

  rememberMiss(url: string) {
    if (this.misses.size > 5000) this.misses.clear();
    this.misses.set(ImageCache.key(url), Date.now() + this.missMs);
  }

  async put(url: string, bytes: Uint8Array): Promise<void> {
    if (bytes.length > this.maxBytes / 4) return;
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await writeFile(join(this.dir, `${ImageCache.key(url)}.img`), bytes, { mode: 0o600 });
      this.size = (this.size ?? (await this.measure())) + bytes.length;
      if (this.size > this.maxBytes) await this.trim();
    } catch {
      /* a cache that cannot write is only slower */
    }
  }

  private async measure(): Promise<number> {
    let total = 0;
    for (const f of await readdir(this.dir).catch(() => [] as string[])) total += (await stat(join(this.dir, f)).catch(() => null))?.size ?? 0;
    return total;
  }

  private async trim(): Promise<void> {
    const files = await Promise.all((await readdir(this.dir).catch(() => [] as string[])).map(async (f) => ({ f, s: await stat(join(this.dir, f)).catch(() => null) })));
    const live = files.filter((x) => x.s).sort((a, b) => a.s!.mtimeMs - b.s!.mtimeMs);
    let total = live.reduce((n, x) => n + x.s!.size, 0);
    for (const x of live) {
      if (total <= this.maxBytes * 0.8) break;
      await rm(join(this.dir, x.f), { force: true });
      total -= x.s!.size;
    }
    this.size = total;
  }
}

/**
 * Who may fetch from the network, and when. Three parts:
 * - A per-mailbox count per minute (`perMinute`): past it the route answers 429. Only new network fetches count;
 *   cache hits and fetches shared with another reader are free.
 * - App-wide slots (`slots`, 8 by default): at most that many fetches run at once for the whole server. A caller
 *   that finds them taken waits in line (first in, first out) instead of being refused. A slot that frees is handed
 *   straight to the next caller in line, so a newcomer arriving in the same tick can never jump the line or push
 *   the count past the cap. A caller waits at most `maxWaitMs`, and the line holds at most `maxQueue`; past either
 *   it is refused (429) rather than held for ever. The fetch's own 8 seconds start only once it has a slot.
 * - In-flight sharing: two readers asking for the same address share one fetch, one count and one slot.
 */
export class ImageGate {
  private windows = new Map<string, { start: number; n: number }>();
  private running = 0;
  private line: Array<{ go: () => void; timer: ReturnType<typeof setTimeout> }> = [];
  private inflight = new Map<string, Promise<ImageFetchResult>>();
  constructor(private o: { perMinute?: number; slots?: number; maxWaitMs?: number; maxQueue?: number } = {}) {}

  get perMinute() { return this.o.perMinute ?? 120; }
  get slots() { return this.o.slots ?? 8; }
  /** What is happening right now, for tests. */
  stats() { return { running: this.running, waiting: this.line.length, inflight: this.inflight.size }; }

  /** True when the mailbox may start one more network fetch this minute (and counts it). */
  count(mailboxId: string): boolean {
    const now = Date.now();
    let w = this.windows.get(mailboxId);
    if (!w || now - w.start >= 60_000) { w = { start: now, n: 0 }; this.windows.set(mailboxId, w); }
    if (w.n >= this.perMinute) return false;
    w.n++;
    return true;
  }

  /** Waits for a slot. Resolves with a release function, or null when the wait was too long or the line full. */
  acquire(): Promise<(() => void) | null> {
    if (this.running < this.slots) { this.running++; return Promise.resolve(this.releaser()); }
    if (this.line.length >= (this.o.maxQueue ?? 500)) return Promise.resolve(null);
    return new Promise((resolve) => {
      const entry = {
        go: () => { clearTimeout(entry.timer); resolve(this.releaser()); },
        timer: setTimeout(() => { const i = this.line.indexOf(entry); if (i >= 0) this.line.splice(i, 1); resolve(null); }, this.o.maxWaitMs ?? 20_000),
      };
      this.line.push(entry);
    });
  }

  private releaser(): () => void {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      // Hand the slot to the next in line without ever freeing it, so `running` never dips and nobody slips in.
      const next = this.line.shift();
      if (next) next.go();
      else this.running--;
    };
  }

  /**
   * The one way the route fetches: shares a fetch already running for the same key, else counts the mailbox's
   * minute, waits for a slot and runs `work`. Answers "limited" when the minute is used up or the wait failed.
   */
  async run(key: string, mailboxId: string, work: () => Promise<ImageFetchResult>): Promise<ImageFetchResult | "limited"> {
    const shared = this.inflight.get(key);
    if (shared) return shared;
    if (!this.count(mailboxId)) return "limited";
    let settle!: (r: ImageFetchResult | "limited") => void;
    const p = new Promise<ImageFetchResult | "limited">((r) => (settle = r));
    // Joiners only ever see a real result; a "limited" wait is re-answered as a refusal for them.
    const forJoiners = p.then((r) => (r === "limited" ? ({ ok: false, reason: "busy" } as ImageFetchResult) : r));
    this.inflight.set(key, forJoiners);
    try {
      const release = await this.acquire();
      if (!release) { settle("limited"); return "limited"; }
      try {
        const r = await work();
        settle(r);
        return r;
      } finally {
        release();
      }
    } catch (e) {
      settle({ ok: false, reason: "could not be reached" });
      throw e;
    } finally {
      this.inflight.delete(key);
    }
  }
}

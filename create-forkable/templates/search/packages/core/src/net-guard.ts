// Outside fetches that a person's input can aim (import a source by URL): public
// addresses only (E-34). The address is parsed, not pattern-matched, so every way to
// write a private address is caught (hex, octal and decimal IPv4 after URL parsing,
// IPv4-mapped, -compatible, NAT64 and 6to4 IPv6), and the connection is pinned to the
// address that was checked, so a name that answers differently the second time (DNS
// rebinding) cannot move it.

import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";

/** 4 bytes for IPv4 text, else null. Expects dotted decimal (what URL parsing produces). */
function v4Bytes(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const b = m.slice(1).map(Number);
  return b.every((x) => x <= 255) ? b : null;
}

/** 16 bytes for IPv6 text (with an optional dotted IPv4 tail, no zone), else null. */
function v6Bytes(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (s.includes("%")) s = s.slice(0, s.indexOf("%"));
  let tail: number[] = [];
  const dot = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dot) {
    const b = v4Bytes(dot[1]!);
    if (!b) return null;
    tail = b;
    s = s.slice(0, -dot[1]!.length) + "0:0";
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (h: string) => (h ? h.split(":") : []);
  const head = parse(halves[0]!), rest = halves.length === 2 ? parse(halves[1]!) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const bytes = groups.flatMap((g) => { const n = parseInt(g, 16); return [n >> 8, n & 255]; });
  if (tail.length) bytes.splice(12, 4, ...tail);
  return bytes;
}

function v4Private(b: number[]): boolean {
  const [a, c] = [b[0]!, b[1]!];
  return a === 0 || a === 10 || a === 127 || a >= 224 // this network, private, loopback, multicast and reserved
    || (a === 100 && c >= 64 && c <= 127) // carrier-grade NAT
    || (a === 169 && c === 254) // link-local, cloud metadata
    || (a === 172 && c >= 16 && c <= 31)
    || (a === 192 && c === 168)
    || (a === 192 && c === 0 && (b[2] === 0 || b[2] === 2)) // IETF protocol assignments, TEST-NET-1
    || (a === 198 && (c === 18 || c === 19)) // benchmarking
    || (a === 198 && c === 51 && b[2] === 100) || (a === 203 && c === 0 && b[2] === 113); // TEST-NET-2/3
}

/**
 * True for every address that is not on the public internet. Text that is not an IP
 * address counts as private (refuse what cannot be checked).
 */
export function isPrivateAddress(ip: string): boolean {
  const s = ip.replace(/^\[|\]$/g, "");
  if (isIP(s) === 4) return v4Private(v4Bytes(s)!);
  const b = v6Bytes(s);
  if (!b) return true;
  const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  const v4 = b.slice(12, 16);
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return v4Private(v4); // ::ffff:a.b.c.d mapped
  if (zero(0, 12)) return true; // ::, ::1 and the deprecated ::a.b.c.d compatible form
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return v4Private(v4) || zero(4, 12) === false; // NAT64 64:ff9b::/96 (and 64:ff9b:1::/48 local use)
  if (b[0] === 0x20 && b[1] === 0x02) return v4Private(b.slice(2, 6)); // 6to4 2002::/16
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return true; // Teredo 2001::/32 hides its address
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true; // documentation
  if ((b[0]! & 0xfe) === 0xfc) return true; // unique local fc00::/7
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return true; // link-local fe80::/10
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0xc0) return true; // site-local fec0::/10
  if (b[0] === 0xff) return true; // multicast
  if (b[0] === 0x01 && zero(1, 8)) return true; // discard 100::/64
  return false;
}

export class BlockedAddress extends Error {}

export interface PublicFetchOptions {
  timeoutMs: number;
  maxBytes: number;
  headers?: Record<string, string>;
  /** Tests: resolve names without DNS. */
  resolve?: (host: string) => Promise<string[]>;
  /** Tests only: a local server stands in for a public one. */
  testAllow?: (ip: string) => boolean;
  /** Tests only: trust a test certificate. */
  ca?: string;
}

export interface PublicFetchResult { status: number; location: string | null; body: Buffer; tooBig: boolean }

/**
 * GET an https URL on the public internet. Every address the name resolves to must be
 * public; the connection goes to the first one, pinned (no second lookup), with the
 * real name for TLS. Redirects are returned, never followed.
 */
export async function fetchPublic(url: URL, o: PublicFetchOptions): Promise<PublicFetchResult> {
  if (url.protocol !== "https:") throw new BlockedAddress("Only https addresses.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const literal = isIP(host) !== 0;
  const addrs = literal ? [host] : await (o.resolve ?? (async (h) => (await dnsLookup(h, { all: true, verbatim: true })).map((a) => a.address)))(host).catch(() => []);
  if (!addrs.length) throw new BlockedAddress(`Could not find ${host}.`);
  if (addrs.some((a) => isPrivateAddress(a) && !o.testAllow?.(a))) throw new BlockedAddress("must be on the public internet");
  const pinned = addrs[0]!;
  const family = isIP(pinned);
  const lookup: LookupFunction = (_name, opts, cb) => {
    if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: pinned, family }]);
    else cb(null, pinned, family);
  };
  return new Promise((done, fail) => {
    const req = httpsRequest(url, { method: "GET", lookup, servername: literal ? undefined : host, agent: false, headers: o.headers, timeout: o.timeoutMs, ...(o.ca ? { ca: o.ca } : {}) }, (res) => {
      const status = res.statusCode ?? 0;
      const location = typeof res.headers.location === "string" ? res.headers.location : null;
      if (status >= 300 && status < 400) { res.resume(); done({ status, location, body: Buffer.alloc(0), tooBig: false }); return; }
      const parts: Buffer[] = [];
      let size = 0;
      res.on("data", (d: Buffer) => {
        size += d.length;
        if (size > o.maxBytes) { res.destroy(); done({ status, location, body: Buffer.alloc(0), tooBig: true }); return; }
        parts.push(d);
      });
      res.on("end", () => done({ status, location, body: Buffer.concat(parts), tooBig: false }));
      res.on("error", fail);
    });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", fail);
    req.end();
  });
}

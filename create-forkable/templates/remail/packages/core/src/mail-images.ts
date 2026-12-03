// Pictures in a mail, numbered once. The reader and the server's image route both call `mailImageRefs` on the same
// stored HTML, so "image 3 of this message" means the same picture on both sides. The route takes a message and a
// number, never a URL: it can only ever fetch a picture that is already in the person's own mail.
// Pure: no network, no DOM, so it runs in the browser, in Node and in the Worker.

export type MailImageKind = "img" | "background" | "style";

export interface MailImageRef {
  /** Position in the numbering, from 0. */
  n: number;
  /** The absolute http(s) address, entities decoded. Protocol-relative addresses become https. */
  url: string;
  /** Where it came from: an <img src>, a `background` attribute, or a url() in CSS (a style attribute or a <style> block). */
  kind: MailImageKind;
  /** A tracking pixel: an <img> 1 to 3 px wide or high. Never fetched, never shown. */
  pixel: boolean;
  /** Where the raw value sits in the HTML, for rewriting in place. `end` is exclusive. */
  start: number;
  end: number;
}

/** At most this many pictures are numbered in one message; the rest stay blocked. */
export const MAIL_IMAGE_MAX = 200;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d: string) => safeChar(Number(d)))
    .replace(/&([a-z]+);/gi, (m, name: string) => ENTITIES[name.toLowerCase()] ?? m);
}
const safeChar = (cp: number) => (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "");

/** The absolute address a mail names, or null when it is not a remote http(s) picture. */
export function remoteImageUrl(raw: string): string | null {
  // Browsers drop tabs and newlines inside URLs and trim the ends; do the same so both sides agree.
  // An entity-quoted url(&quot;…&quot;) in a style attribute decodes to a quoted value: drop the quotes.
  let v = decodeEntities(raw).replace(/[\t\n\r]/g, "").trim().replace(/^(["'])([\s\S]*)\1$/, "$2").trim();
  if (/^\/\//.test(v)) v = `https:${v}`;
  if (!/^https?:\/\//i.test(v)) return null;
  if (v.length > 4096) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** Blanks out comments with spaces, keeping every position, so a picture inside an Outlook-only comment is not numbered. */
function blankComments(html: string): string {
  return html.replace(/<!--[\s\S]*?(-->|$)/g, (m) => " ".repeat(m.length));
}

const ATTR = (name: string) => new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>"']+))`, "i");
const dimOf = (attrs: string, name: "width" | "height") => {
  const m = attrs.match(new RegExp(`\\s${name}\\s*=\\s*["']?\\s*(\\d+)`, "i")) ?? attrs.match(new RegExp(`(?:^|[;"'\\s])${name}\\s*:\\s*(\\d+)px`, "i"));
  return m ? Number(m[1]) : null;
};

interface Found { url: string; kind: MailImageKind; pixel: boolean; start: number; end: number }

/** Every url(...) in a CSS text, with positions relative to `offset`. */
function cssUrls(css: string, offset: number, kind: MailImageKind, out: Found[]) {
  const re = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi;
  for (const m of css.matchAll(re)) {
    const raw = m[1] ?? m[2] ?? m[3] ?? "";
    const url = remoteImageUrl(raw);
    if (!url) continue;
    // Point at the raw value inside the parentheses (inside the quotes when quoted).
    const inner = m[0].indexOf(raw, 4);
    const start = offset + (m.index ?? 0) + (inner >= 0 ? inner : 4);
    out.push({ url, kind, pixel: false, start, end: start + raw.length });
  }
}

/** Where an attribute's value sits inside a tag: the value itself, without quotes. */
function attrValue(tag: string, name: string): { raw: string; at: number } | null {
  const m = tag.match(ATTR(name));
  if (!m || m.index === undefined) return null;
  const raw = m[2] ?? m[3] ?? m[4] ?? "";
  const quoted = m[2] !== undefined || m[3] !== undefined;
  const valueStart = m.index + m[0].length - raw.length - (quoted ? 1 : 0);
  return { raw, at: valueStart };
}

/**
 * The remote pictures of a message, in the order they appear: <img src>, `background="…"`, and url() in style
 * attributes and <style> blocks. Comments are skipped. Capped at MAIL_IMAGE_MAX.
 */
export function mailImageRefs(html: string): MailImageRef[] {
  if (!html) return [];
  const text = blankComments(html);
  const found: Found[] = [];
  // <style> blocks first; their insides are CSS, not tags.
  const styleBlocks: Array<[number, number]> = [];
  for (const m of text.matchAll(/<style\b[^>]*>([\s\S]*?)(<\/style\s*>|$)/gi)) {
    const open = m[0].length - (m[1]?.length ?? 0) - (m[2]?.length ?? 0);
    const cssStart = (m.index ?? 0) + open;
    cssUrls(m[1] ?? "", cssStart, "style", found);
    styleBlocks.push([m.index ?? 0, (m.index ?? 0) + m[0].length]);
  }
  const inStyle = (i: number) => styleBlocks.some(([a, b]) => i >= a && i < b);
  for (const m of text.matchAll(/<([a-z][a-z0-9:-]*)\b([^>]*)>/gi)) {
    const at = m.index ?? 0;
    if (inStyle(at)) continue;
    const tag = m[0];
    const name = m[1]!.toLowerCase();
    if (name === "img") {
      const src = attrValue(tag, "src");
      const url = src ? remoteImageUrl(src.raw) : null;
      if (src && url) {
        const w = dimOf(m[2]!, "width");
        const h = dimOf(m[2]!, "height");
        found.push({ url, kind: "img", pixel: (w !== null && w <= 3) || (h !== null && h <= 3), start: at + src.at, end: at + src.at + src.raw.length });
      }
    }
    const bg = attrValue(tag, "background");
    const bgUrl = bg ? remoteImageUrl(bg.raw) : null;
    if (bg && bgUrl) found.push({ url: bgUrl, kind: "background", pixel: false, start: at + bg.at, end: at + bg.at + bg.raw.length });
    const style = attrValue(tag, "style");
    if (style && /url\(/i.test(style.raw)) cssUrls(style.raw, at + style.at, "style", found);
  }
  found.sort((a, b) => a.start - b.start);
  return found.slice(0, MAIL_IMAGE_MAX).map((f, n) => ({ n, ...f }));
}

/** A transparent 1x1 GIF: what a tracking pixel becomes, so it neither loads nor shows. */
export const BLANK_PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * Rewrites every numbered picture in place. `to` gets each ref and answers the new address, or null to leave it.
 * The answer is written as is, so it must be safe inside an attribute and inside url(): no quotes, no spaces, no
 * parentheses, no `&` or `<`. Tracking pixels always become BLANK_PIXEL.
 */
export function rewriteMailImages(html: string, to: (ref: MailImageRef) => string | null): string {
  const refs = mailImageRefs(html);
  let out = "";
  let last = 0;
  for (const ref of refs) {
    const next = ref.pixel ? BLANK_PIXEL : to(ref);
    if (next === null) continue;
    if (/["'()<>&\s\\]/.test(next)) continue;
    out += html.slice(last, ref.start) + next;
    last = ref.end;
  }
  return out + html.slice(last);
}

/** The path of the route that serves picture `n` of a message. The reader puts the app's origin in front. */
export function mailImagePath(mailboxId: string, messageId: string, n: number): string {
  return `/api/v1/mailboxes/${encodeURIComponent(mailboxId)}/messages/${encodeURIComponent(messageId)}/images/${n}`;
}

// ---- What the bytes really are ---------------------------------------------------------

export type SniffedImage = "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/avif" | "image/x-icon" | "image/bmp" | "image/svg+xml";

/** The image type the first bytes prove, or null. The sender's Content-Type is never trusted. */
export function sniffImage(b: Uint8Array): SniffedImage | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  const ascii = (i: number, s: string) => at(i, ...Array.from(s, (ch) => ch.charCodeAt(0)));
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (b.length >= 6 && (ascii(0, "GIF87a") || ascii(0, "GIF89a"))) return "image/gif";
  if (b.length >= 12 && ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  if (b.length >= 12 && ascii(4, "ftyp")) {
    // The major brand, or a compatible brand within the ftyp box.
    const size = Math.min(((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0, b.length, 64);
    for (let i = 8; i + 4 <= Math.max(size, 12); i += 4) if (ascii(i, "avif") || ascii(i, "avis")) return "image/avif";
    return null;
  }
  if (b.length >= 6 && at(0, 0x00, 0x00, 0x01, 0x00) && (b[4]! | b[5]!) !== 0) return "image/x-icon";
  if (b.length >= 14 && ascii(0, "BM")) return "image/bmp";
  // SVG: text whose first element is <svg>, after an optional BOM, XML declaration, doctype and comments.
  const head = new TextDecoder("utf-8", { fatal: false }).decode(b.subarray(0, 1024)).replace(/^﻿/, "");
  const rest = head.replace(/^\s*(<\?xml[^>]*\?>\s*)?((<!--[\s\S]*?-->|<!doctype[^>]*>)\s*)*/i, "");
  if (/^<svg[\s>]/i.test(rest)) return "image/svg+xml";
  return null;
}

// ---- Which addresses the server may call ----------------------------------------------

function v4Parts(ip: string): number[] | null {
  const p = ip.split(".");
  if (p.length !== 4 || !p.every((x) => /^\d{1,3}$/.test(x))) return null;
  const n = p.map(Number);
  return n.every((x) => x <= 255) ? n : null;
}

/** Eight 16-bit groups, or null. Accepts :: compression and a dotted IPv4 tail. */
function v6Hextets(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) {
    const p = v4Parts(tail[1]!);
    if (!p) return null;
    s = s.slice(0, -tail[1]!.length) + `${((p[0]! << 8) | p[1]!).toString(16)}:${((p[2]! << 8) | p[3]!).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (x: string) => (x ? x.split(":") : []);
  const head = parse(halves[0]!), rest = halves.length === 2 ? parse(halves[1]!) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const all = [...head, ...Array(fill).fill("0"), ...rest];
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

/**
 * True only for an address on the public internet. Refuses loopback, private, link-local, carrier NAT, benchmark,
 * multicast, reserved and unspecified IPv4; for IPv6 only global unicast (2000::/3) passes, which refuses ::1, ::,
 * unique local, link-local, multicast and IPv4-mapped in every spelling; documentation and Teredo are refused, and
 * 6to4 is judged by the IPv4 address it carries. Anything that does not parse is refused.
 */
export function isPublicAddress(ip: string): boolean {
  const v4 = v4Parts(ip);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    return !(a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224);
  }
  const h = v6Hextets(ip);
  if (!h) return false;
  if ((h[0]! & 0xe000) !== 0x2000) return false;
  if (h[0] === 0x2001 && h[1] === 0x0db8) return false;
  if (h[0] === 0x2001 && h[1] === 0x0000) return false;
  if (h[0] === 0x2002) return isPublicAddress(`${h[1]! >> 8}.${h[1]! & 255}.${h[2]! >> 8}.${h[2]! & 255}`);
  return true;
}

/** Why the server must not fetch this address for a mail picture, or null. Scheme and credentials; the host is checked after it resolves. */
export function imageUrlProblem(url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return "not a URL"; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "not http or https";
  if (u.username || u.password) return "carries a user name or a password";
  if (url.length > 4096) return "too long";
  return null;
}

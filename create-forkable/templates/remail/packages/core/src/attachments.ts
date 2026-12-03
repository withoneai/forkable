import type { MailAttachment } from "./types.js";

// Attachments, the safe way. Remail stores only what a file is (name, type,
// size); the bytes are fetched from the provider when the user asks for
// them and streamed straight through. Nothing here trusts the sender: the
// name is rewritten, active content is never served as itself, and nothing
// is shown inline unless it is on a short list of harmless types.

/** The most Remail will stream for one file (Gmail's own limit is 25 MB). */
export const ATTACHMENT_MAX_BYTES = 30 * 1024 * 1024;

/** Types a browser may show in place when the caller asks for it. Everything else is always a download. */
const INLINE_OK = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain"]);

/** Content a browser would run or render as a page. Served as a download of plain bytes, never as itself. */
const ACTIVE_TYPE = /html|svg|xml|javascript|ecmascript|x-shockwave|x-msdownload|x-sh\b|hta\b/i;
const ACTIVE_EXT = /\.(html?|xhtml|shtml|svg|svgz|xml|xsl|xslt|js|mjs|cjs|hta|swf|jar|vbs|wsf|url|lnk|scf)$/i;

/** True for a file a browser could execute or render as a document: it is never shown inline and never served with its own type. */
export function isActiveContent(filename: string, mimeType: string): boolean {
  return ACTIVE_TYPE.test(mimeType) || ACTIVE_EXT.test(filename.trim());
}

/**
 * A file name that is safe to hand to a browser and a file system: no path,
 * no control characters, no quotes or header syntax, no leading dots, at most
 * 150 characters with the extension kept. "attachment" when nothing is left.
 */
export function safeAttachmentName(name: string | null | undefined): string {
  let n = (name ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, "") // control and direction-override characters
    .replace(/^.*[\\/]/, "")          // any path
    .replace(/["<>|:*?;\\/%]/g, "_")  // header and file-system syntax
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")              // no hidden or relative names
    .replace(/[. ]+$/, "");
  if (n.length > 150) {
    const ext = /\.[A-Za-z0-9]{1,10}$/.exec(n)?.[0] ?? "";
    n = `${n.slice(0, 150 - ext.length)}${ext}`;
  }
  return n || "attachment";
}

const asciiOnly = (s: string) => s.replace(/[^\x20-\x7e]/g, "_");
const rfc5987 = (s: string) => encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The response headers for one attachment. Always `nosniff`, a sandboxing
 * CSP and no caching. `Content-Disposition` is `attachment` with the
 * sanitized name, unless `inline` was asked for and the type is on the short
 * list of harmless ones. HTML, SVG, XML and scripts are never inline and are
 * sent as `application/octet-stream`.
 */
export function attachmentHeaders(att: Pick<MailAttachment, "filename" | "mimeType">, opts: { inline?: boolean; length?: number } = {}): Record<string, string> {
  const name = safeAttachmentName(att.filename);
  const declared = /^[\w.+-]+\/[\w.+-]+$/.test(att.mimeType.trim()) ? att.mimeType.trim().toLowerCase() : "application/octet-stream";
  const active = isActiveContent(att.filename, declared);
  const type = active ? "application/octet-stream" : declared;
  const inline = Boolean(opts.inline) && !active && INLINE_OK.has(type);
  return {
    "Content-Type": type,
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${asciiOnly(name)}"; filename*=UTF-8''${rfc5987(name)}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "Cache-Control": "private, no-store",
    ...(opts.length !== undefined ? { "Content-Length": String(opts.length) } : {}),
  };
}

/** Numbers attachments a1, a2, … in message order. The provider's own id rides along for the download call. */
export function numberAttachments(items: { filename?: string | null; mimeType?: string | null; size?: number | null; providerId?: string | null }[]): MailAttachment[] {
  const out: MailAttachment[] = [];
  for (const it of items) {
    if (!it.providerId || !it.filename?.trim()) continue;
    out.push({ id: `a${out.length + 1}`, filename: it.filename.trim().slice(0, 300), mimeType: (it.mimeType ?? "").trim() || "application/octet-stream", size: Math.max(0, Math.round(Number(it.size ?? 0)) || 0), providerId: it.providerId });
  }
  return out;
}

/** "12 KB", "3.4 MB": for ledger lines. */
export function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

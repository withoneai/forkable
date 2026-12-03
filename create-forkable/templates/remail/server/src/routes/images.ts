import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import { join } from "node:path";
import { ImageCache, ImageGate, fetchMailImage, mailImageRefs, schema } from "@remail/core";
import type { AppEnv, Deps } from "../deps.js";
import { loadMailboxCtx, storedHtml } from "./lib.js";

// Pictures in mail, fetched by the server (docs/CONTRACT.md, "Mail images"). The route takes a message and a number,
// never an address: the server reads that message's stored HTML for a mailbox this session owns (through
// `storedHtml`, the same reader the thread HTML route uses), takes picture n itself (core `mailImageRefs`, the same
// numbering the reader uses) and fetches it with the guard in core `fetchMailImage`. So nobody can make it fetch an
// address that is not in their own mail, and the sender sees this server, never the person's browser. Every
// refusal is the same plain 404, with nothing of what the host sent. Only live mailboxes fetch: the keyless sample
// never touches the network.

export const imageRoutes = new Hono<AppEnv>();

const caches = new WeakMap<Deps, ImageCache>();
const gates = new WeakMap<Deps, ImageGate>();
const cacheFor = (deps: Deps) => {
  let c = deps.imageCache ?? caches.get(deps);
  if (!c) { c = new ImageCache(join(deps.env.HOME, "cache", "images")); caches.set(deps, c); }
  return c;
};
const gateFor = (deps: Deps) => {
  let g = deps.imageGate ?? gates.get(deps);
  if (!g) { g = new ImageGate(); gates.set(deps, g); }
  return g;
};

const IMAGE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "private, max-age=86400",
} as const;

const gone = () => new Response(null, { status: 404, headers: { "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff" } });
const busy = () => new Response(null, { status: 429, headers: { "Retry-After": "30", "Cache-Control": "no-store" } });

imageRoutes.get("/mailboxes/:id/messages/:messageId/images/:n", async (c) => {
  const deps = c.get("deps");
  let mailbox;
  try {
    ({ mailbox } = await loadMailboxCtx(c));
  } catch {
    return gone();
  }
  // The sample (and anything else that is not a live mailbox) never fetches. Tests open this in code only.
  if (mailbox.source !== "live" && !deps.imageAllowNonLive) return gone();
  const n = c.req.param("n");
  if (!/^\d{1,4}$/.test(n)) return gone();
  const [msg] = await deps.db
    .select({ html: schema.messages.html, rawBody: schema.messages.rawBody })
    .from(schema.messages)
    .where(and(eq(schema.messages.id, c.req.param("messageId")), eq(schema.messages.mailboxId, mailbox.id)))
    .limit(1);
  if (!msg) return gone();
  const html = storedHtml(mailbox, msg);
  if (!html) return gone();
  const ref = mailImageRefs(html)[Number(n)];
  // A tracking pixel is never fetched, whoever asks.
  if (!ref || ref.pixel) return gone();

  const cache = cacheFor(deps);
  const hit = await cache.get(ref.url);
  if (hit === "miss") return gone();
  if (hit) return new Response(hit.bytes as Uint8Array<ArrayBuffer>, { status: 200, headers: { ...IMAGE_HEADERS, "Content-Type": hit.type } });

  // One fetch per address at a time, shared by every reader who asks meanwhile; waits for a slot, never refused for one.
  const got = await gateFor(deps).run(ImageCache.key(ref.url), mailbox.id, async () => {
    const r = await fetchMailImage(ref.url, deps.imageIo ?? {});
    if (r.ok) await cache.put(ref.url, r.bytes);
    else cache.rememberMiss(ref.url);
    return r;
  });
  if (got === "limited" || (!got.ok && got.reason === "busy")) return busy();
  if (!got.ok) return gone();
  return new Response(got.bytes as Uint8Array<ArrayBuffer>, { status: 200, headers: { ...IMAGE_HEADERS, "Content-Type": got.type } });
});

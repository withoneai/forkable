// Security headers and request checks for every response (audit C, E-37).
// Searchable runs on this computer; nothing it serves is meant to sit inside another page.

import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./deps.js";

/** The server-rendered OAuth pages need only their inline style and SVG. */
export const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'";

/**
 * E-37: no framing (clickjacking on the consent page), no MIME sniffing, no referrer
 * (the authorization code travels in a query string), on every response.
 */
export const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  let h = c.res.headers;
  try { h.set("X-Content-Type-Options", "nosniff"); } catch { c.res = new Response(c.res.body, c.res); h = c.res.headers; }
  h.set("X-Content-Type-Options", "nosniff");
  h.set("Referrer-Policy", "no-referrer");
  h.set("X-Frame-Options", "DENY");
  const type = h.get("content-type") ?? "";
  if (/text\/html/i.test(type)) {
    const path = c.req.path;
    const oauthPage = path === "/authorize" || path.startsWith("/oauth/") || path.startsWith("/api/one/");
    if (!h.has("Content-Security-Policy")) h.set("Content-Security-Policy", oauthPage ? PAGE_CSP : "frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
  }
};

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function portOf(u: URL): string {
  return u.port || (u.protocol === "https:" ? "443" : "80");
}

/** host:port pairs this server answers as: its port and its dev UI's, on loopback names, plus SEARCHABLE_PUBLIC_URL. */
function allowedHosts(deps: AppEnv["Variables"]["deps"]): { hosts: Set<string>; origins: Set<string> } {
  const ports = new Set([String(deps.env.PORT)]);
  const pub = new URL(deps.env.PUBLIC_URL);
  ports.add(portOf(pub));
  if (deps.env.UI_URL) { try { ports.add(portOf(new URL(deps.env.UI_URL))); } catch { /* ignore a bad UI url */ } }
  if (process.env.SEARCHABLE_UI_PORT) ports.add(process.env.SEARCHABLE_UI_PORT);
  const hosts = new Set<string>();
  const origins = new Set<string>();
  for (const p of ports) for (const h of LOOPBACK) {
    if (h === "::1") continue;
    hosts.add(`${h}:${p}`);
    for (const proto of ["http:", "https:"]) origins.add(`${proto}//${h}:${p}`);
  }
  hosts.add(pub.host);
  hosts.add(`${pub.hostname}:${portOf(pub)}`);
  origins.add(pub.origin);
  if (deps.env.UI_URL) { try { origins.add(new URL(deps.env.UI_URL).origin); } catch { /* ignore */ } }
  return { hosts, origins };
}

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * E-35 (DNS rebinding): every request's Host is this computer (or SEARCHABLE_PUBLIC_URL) on the
 * server's or the dev UI's port. E-09 (CSRF): every other port on localhost is the same site
 * to a browser, so SameSite cookies do not stop it; a change needs the exact Origin of this
 * server or its UI (programs send none), a browser that says same-origin, and a JSON body on
 * /api. The consent form keeps its own check, which also accepts Origin "null".
 */
/** Routes with their own, stricter local check and their own words (setup, agents). */
const OWN_CHECK = /^\/api\/v1\/(setup|agents)(\/|$)/;

export const requestGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (OWN_CHECK.test(c.req.path)) return next();
  const deps = c.get("deps");
  const { hosts, origins } = allowedHosts(deps);
  const host = (c.req.header("host") ?? "").toLowerCase();
  if (host && !hosts.has(host)) {
    return c.json({ error: { code: "local_only", message: "Searchable answers only on this computer's own address. Open it at its localhost address." } }, 403);
  }
  if (!SAFE.has(c.req.method)) {
    const path = c.req.path;
    const origin = c.req.header("origin");
    const consentForm = path === "/oauth/consent";
    if (origin && !(consentForm && origin === "null") && !origins.has(origin)) {
      return c.json({ error: { code: "forbidden_origin", message: "This change has to come from Searchable's own page." } }, 403);
    }
    const site = c.req.header("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none" && !consentForm) {
      return c.json({ error: { code: "forbidden_origin", message: "This change has to come from Searchable's own page." } }, 403);
    }
    if (path.startsWith("/api/")) {
      const type = (c.req.header("content-type") ?? "").toLowerCase();
      const hasBody = Number(c.req.header("content-length") ?? 0) > 0 || !!c.req.header("transfer-encoding");
      if ((hasBody || type) && !type.startsWith("application/json")) {
        return c.json({ error: { code: "bad_request", message: "Send the body as JSON (content-type: application/json)." } }, 415);
      }
    }
  }
  return next();
};

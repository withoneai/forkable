// Server-rendered pages for the OAuth flow: the consent page an app's sign-in opens,
// and short message pages for expired or refused requests. Plain HTML so they work
// without the UI build; the Forkable palette, light and dark from the system.

import { readFileSync } from "node:fs";

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

const SCOPE_TEXT: Record<string, string> = {
  "search:read": "Search everything you connected and read what it finds",
  "search:ask": "Ask the assistant about your items (it uses AI calls through One)",
  "sources:write": "Change what Searchable reads: add, edit, pause, update and remove your sources",
  "account:read": "See your account, Access and the activity record",
};

// The app's own mark, the same file the UI serves as its icon (ui/public/icon-48.png), inlined
// because these pages allow images only as data: URIs. A checkout without it falls back to no picture.
const ICON = (() => {
  try { return `data:image/png;base64,${readFileSync(new URL("../../ui/public/icon-48.png", import.meta.url)).toString("base64")}`; } catch { return null; }
})();
const MARK = ICON ? `<img src="${ICON}" width="32" height="32" alt="" aria-hidden="true">` : "";
const HEAD_ICON = ICON ? `<link rel="icon" type="image/png" sizes="48x48" href="${ICON}">` : "";

function shell(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Searchable</title>${HEAD_ICON}
<style>
:root{--bg:#fbfdfc;--card:#fff;--ink:#0b0f0d;--muted:#5d6b64;--line:rgba(0,0,0,.09);--green:#809d08;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#0a0a0a;--card:#161616;--ink:#ededed;--muted:#a1a1a1;--line:rgba(255,255,255,.1);--green:#CCED73}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,sans-serif}
.card{width:min(420px,calc(100vw - 32px));background:var(--card);border:1px solid var(--line);border-radius:16px;padding:28px}
h1{font-size:18px;line-height:1.3;margin:16px 0 4px;font-weight:600}p{margin:0;color:var(--muted)}
ul{list-style:none;margin:20px 0;padding:0;border-top:1px solid var(--line)}li{padding:10px 0;border-bottom:1px solid var(--line);display:flex;gap:10px}
li:before{content:"";flex:none;width:6px;height:6px;border-radius:3px;background:var(--green);margin-top:8px}
.row{display:flex;flex-direction:column;gap:8px;margin-top:20px}
button{font:inherit;font-weight:500;height:40px;border-radius:10px;border:1px solid var(--line);background:transparent;color:var(--ink);cursor:pointer}
button.primary{background:#CCED73;color:#000;border-color:#CCED73}button.primary:hover{background:#b3d258}
button.quiet{border:0;color:var(--muted);height:32px}button:focus-visible{outline:2px solid var(--green);outline-offset:2px}
.who{margin-top:16px;padding:10px 12px;border-radius:10px;border:1px solid var(--line);color:var(--muted)}.who b{color:var(--ink);font-weight:500}
.warn{margin-top:16px;padding:10px 12px;border-radius:10px;border:1px solid #d9a400;color:var(--ink)}.tag{display:inline-block;margin-left:8px;padding:1px 8px;border-radius:999px;border:1px solid #d9a400;font-size:12px;font-weight:500;vertical-align:middle}
.foot{margin-top:18px;font-size:12px;color:var(--muted)}code{font:12px ui-monospace,SFMono-Regular,Menlo,monospace}
</style></head><body><main class="card">${MARK}${body}</main></body></html>`;
}

export interface ConsentInput {
  pendingId: string;
  clientName: string;
  redirectHost: string;
  /** Where the code goes: a loopback address on this computer, an app scheme, or a website. */
  redirectKind?: "loopback" | "app" | "website";
  /** A self-registered app whose name claims one people know (Claude Code, Cursor, ...). */
  unverified?: boolean;
  scopes: string[];
  user: { name: string; isSample: boolean } | null;
  oneConfigured: boolean;
}

/** Scopes that never change anything (E-06). */
const READ_ONLY = new Set(["search:read", "search:ask", "account:read"]);

export function consentPage(i: ConsentInput): string {
  const list = i.scopes.map((s) => `<li>${esc(SCOPE_TEXT[s] ?? s)}</li>`).join("");
  const website = i.redirectKind === "website";
  const btn = (action: string, label: string, cls = "") => `<button type="submit" name="action" value="${action}"${cls ? ` class="${cls}"` : ""}>${esc(label)}</button>`;
  // a website or an unverified name: Continue is not the big button
  const go = website || i.unverified ? "" : "primary";
  const buttons: string[] = [];
  if (i.user) {
    buttons.push(btn("allow", `Continue as ${i.user.name}${i.user.isSample ? " (Acme sample)" : ""}`, go));
    if (i.oneConfigured && i.user.isSample) buttons.push(btn("one", "Sign in with One instead"));
  } else {
    if (i.oneConfigured) buttons.push(btn("one", "Continue with One", go));
    buttons.push(btn("sample", "Use the Acme sample", i.oneConfigured ? "" : go));
  }
  buttons.push(btn("deny", "Cancel", go ? "quiet" : "primary"));
  const who = i.user ? `<div class="who">Signed in as <b>${esc(i.user.name)}</b></div>` : "";
  const note = !i.user && !i.oneConfigured ? `<p class="foot">Sign in with One is off on this computer. Open <code>/setup/connect</code> to turn it on, or try everything on the Acme sample.</p>` : "";
  const readOnly = i.scopes.every((s) => READ_ONLY.has(s));
  const promise = readOnly
    ? "Read only: it can never change anything in your tools or in Searchable."
    : "It can change what Searchable reads and how often, as listed below. It can never change anything in your tools.";
  const where = i.redirectKind === "app" ? "When you continue, it opens an app on this computer." : `When you continue, it sends you back to <b>${esc(i.redirectHost)}</b>.`;
  const warn = [
    website ? `<div class="warn"><b>${esc(i.redirectHost)}</b> is a website, not an app on this computer. Continue only if you started this from that website and trust it.</div>` : "",
    i.unverified ? `<div class="warn">Apps choose their own names, and Searchable cannot check this one. Continue only if you just started this sign-in from that app.</div>` : "",
  ].join("");
  return shell("Allow access", `<h1>${esc(i.clientName)}${i.unverified ? `<span class="tag">Unverified</span>` : ""} wants to use your Searchable</h1>
<p>${where} ${promise}</p>${warn}${who}
<ul>${list}</ul>
<form method="post" action="/oauth/consent"><input type="hidden" name="pending" value="${esc(i.pendingId)}"><div class="row">${buttons.join("")}</div></form>
<p class="foot">Secured by One. Remove this app any time in Settings, Agents.</p>${note}`);
}

export function messagePage(title: string, text: string): string {
  return shell(title, `<h1>${esc(title)}</h1><p>${esc(text)}</p>`);
}

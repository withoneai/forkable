import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { resolvedDark, useTheme } from "@/lib/theme";
import { API_BASE } from "@/lib/api";
import { mailImagePath, rewriteMailImages } from "@remail/core/mail-images";

// How a message body is shown. HTML mail renders inside a sandboxed iframe:
// no scripts can run (the sandbox has no allow-scripts), links open in a new
// tab. Remote pictures never load from the sender: with images on, each one is
// rewritten to the app's own image route (server/src/routes/images.ts), which
// fetches it server side, and the frame's CSP allows pictures only from that
// route, data: and cid:. Tracking pixels are never fetched. With images off,
// quiet placeholders stand in and nothing is requested. Plain text gets tidy
// whitespace and short, clickable links.

const BLOCK_TAGS = /<(script|iframe|object|embed|form|frame|frameset|applet|video|audio)\b[\s\S]*?(<\/\1\s*>|$)/gi;
const EVENT_ATTRS = /\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
const JS_URLS = /(href|src|action|background)\s*=\s*("|')\s*javascript:[^"']*\2/gi;
const META = /<meta\b[^>]*http-equiv[^>]*>/gi;
const STYLESHEETS = /<link\b[^>]*>/gi;
// A srcset would name addresses the numbering does not route; the picture keeps its src.
const SRCSET = /\s(?:srcset|imagesrcset)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;

/** Drops `@media (prefers-color-scheme: dark) { … }` blocks so mail renders in its light design, as Gmail does. Brace-matched, so nested rules survive. */
function stripDarkMedia(css: string): string {
  const re = /@media[^{]*prefers-color-scheme\s*:\s*dark[^{]*\{/gi;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    out += css.slice(last, m.index);
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < css.length && depth > 0) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
      i++;
    }
    last = i;
    re.lastIndex = i;
  }
  return out + css.slice(last);
}

function scrub(html: string): string {
  return html
    .replace(BLOCK_TAGS, "")
    .replace(EVENT_ATTRS, "")
    .replace(JS_URLS, '$1=$2#$2')
    .replace(META, "")
    .replace(STYLESHEETS, "")
    .replace(SRCSET, "")
    .replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_, attrs: string, css: string) => `<style${attrs}>${stripDarkMedia(css)}</style>`);
}

// A quiet grey block stands in for every remote image while images are blocked,
// so the layout holds and nothing shows a broken-image glyph. Tracking pixels
// (1 to 3 px) are hidden outright.
const PLACEHOLDER = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' width='100%' height='100%'><rect width='100%' height='100%' fill='#e9e7e2'/></svg>",
);
const IMG_TAG = /<img\b([^>]*)>/gi;
const SRC_ATTR = /\ssrc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i;
const DIM = (attrs: string, name: "width" | "height") => {
  const m = attrs.match(new RegExp(`\\s${name}\\s*=\\s*["']?(\\d+)`, "i")) ?? attrs.match(new RegExp(`${name}\\s*:\\s*(\\d+)px`, "i"));
  return m ? Number(m[1]) : null;
};

function withPlaceholders(html: string): string {
  return html.replace(IMG_TAG, (tag: string, attrs: string) => {
    const src = attrs.match(SRC_ATTR)?.[1]?.replace(/^["']|["']$/g, "") ?? "";
    if (!/^https?:/i.test(src) && !/^\/\//.test(src)) return tag;
    const w = DIM(attrs, "width");
    const h = DIM(attrs, "height");
    if ((w !== null && w <= 3) || (h !== null && h <= 3)) return `<img${attrs.replace(SRC_ATTR, "")} src="${PLACEHOLDER}" style="display:none" data-pixel>`;
    const sized = w !== null && h !== null && w > 0 && h > 0 ? ` style="aspect-ratio:${w}/${h}"` : "";
    return `<img${attrs.replace(SRC_ATTR, "")} src="${PLACEHOLDER}" data-blocked${sized}>`;
  });
}

// ---- Simple or designed --------------------------------------------------------
// Most mail a person writes, and most plain letters from a product, are a few paragraphs wrapped in
// layout tables with white or see-through backgrounds. That is not a design to protect: it should read
// on the app's own page, in the app's own ink, in either theme. Mail that really is designed (a coloured
// background, pictures, columns) keeps the light page it was made for.

type Rgba = { r: number; g: number; b: number; a: number };
const NAMED_COLORS: Record<string, string> = { white: "#ffffff", black: "#000000", gray: "#808080", grey: "#808080", silver: "#c0c0c0", dimgray: "#696969", dimgrey: "#696969", darkgray: "#a9a9a9", darkgrey: "#a9a9a9", lightgray: "#d3d3d3", lightgrey: "#d3d3d3", whitesmoke: "#f5f5f5", snow: "#fffafa", ivory: "#fffff0", gainsboro: "#dcdcdc" };

function parseColor(raw: string | null | undefined): Rgba | null {
  if (!raw) return null;
  let v = raw.trim().toLowerCase().replace(/\s*!important$/, "");
  if (!v || v === "inherit" || v === "initial" || v === "unset" || v === "currentcolor") return null;
  if (v === "transparent" || v === "none") return { r: 255, g: 255, b: 255, a: 0 };
  if (NAMED_COLORS[v]) v = NAMED_COLORS[v]!;
  let m = v.match(/^#([0-9a-f]{3,8})$/);
  if (m) {
    const h = m[1]!;
    if (h.length === 3 || h.length === 4) return { r: parseInt(h[0]! + h[0]!, 16), g: parseInt(h[1]! + h[1]!, 16), b: parseInt(h[2]! + h[2]!, 16), a: h.length === 4 ? parseInt(h[3]! + h[3]!, 16) / 255 : 1 };
    if (h.length === 6 || h.length === 8) return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
    return null;
  }
  m = v.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/);
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? Number(m[4].slice(0, -1)) / 100 : Number(m[4]);
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a };
  }
  // A named or exotic colour we do not know: treat it as a real colour.
  return /^[a-z]+$/.test(v) || /^(hsl|oklch|lab|color)/.test(v) ? { r: 200, g: 60, b: 60, a: 1 } : null;
}
const luminance = (c: Rgba) => (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
const neutral = (c: Rgba) => Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) <= 24;
/** A brand colour that is too dark for the dark page keeps its hue and gets lighter, so a link still reads as that link. */
const liftForDark = (c: Rgba) => { const k = 0.42; const f = (v: number) => Math.round(v + (255 - v) * k); return `rgb(${f(c.r)},${f(c.g)},${f(c.b)})`; };
/** A background that is no background: see-through, white, or a grey so light it reads as the page. */
const blankBackground = (c: Rgba | null) => !c || c.a < 0.05 || (neutral(c) && luminance(c) >= 0.93);

const cssValue = (style: string, prop: string) => {
  const m = style.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, "i"));
  return m ? m[1]!.trim() : null;
};
/** The colour inside a `background` shorthand ("#fff url(x) no-repeat"), or of `background-color`. */
function backgroundOf(style: string): { color: Rgba | null; image: boolean } {
  const bc = cssValue(style, "background-color");
  const bg = cssValue(style, "background");
  const image = /url\(|gradient\(/i.test(`${bg ?? ""} ${cssValue(style, "background-image") ?? ""}`);
  const token = bc ?? bg?.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|\b[a-z]+\b/i)?.[0] ?? null;
  return { color: parseColor(token), image };
}
const hiddenEl = (el: Element) => /display\s*:\s*none|max-height\s*:\s*0|visibility\s*:\s*hidden/i.test(el.getAttribute("style") ?? "");
const insideHidden = (el: Element) => { for (let n: Element | null = el; n; n = n.parentElement) if (hiddenEl(n)) return true; return false; };
const attrNumber = (el: Element, name: string) => { const v = Number.parseInt(el.getAttribute(name) ?? "", 10); return Number.isFinite(v) ? v : null; };

/** How much of the mail's own CSS we read. A hostile mail controls both the selectors and how many there are. */
export const SELECTOR_LIMITS = { count: 400, length: 300, ms: 40 } as const;

/**
 * Runs the mail's own selectors on the inert copy (nothing loads, nothing runs), within limits: at most
 * `count` selectors, none longer than `length`, none with `:has(` (whose cost grows with the tree), and no more
 * than `ms` in all. Returns null once the budget is spent, so the caller stops reading the stylesheet.
 */
function selectorRunner(doc: Document): (selector: string) => Element[] | null {
  let used = 0;
  const started = performance.now();
  return (selector) => {
    if (used >= SELECTOR_LIMITS.count || performance.now() - started > SELECTOR_LIMITS.ms) return null;
    used++;
    if (!selector || selector.length > SELECTOR_LIMITS.length || /:has\s*\(/i.test(selector)) return [];
    try { return Array.from(doc.querySelectorAll(selector)); } catch { return []; }
  };
}

export interface MailLook {
  /** True when the mail has a design of its own to protect. */
  designed: boolean;
  /** True when it paints its own background edge to edge, so the card around it adds no padding. */
  bleed: boolean;
  /** Designed mail that paints its own body: that colour, as rgb() we wrote, so the whole frame carries it. */
  paint?: string | null;
  /** For simple mail: the same markup with its white backgrounds and dark inks taken out. Null when designed. */
  html: string | null;
}

/** `dark` only matters for simple mail: a dark brand colour that would vanish on the dark page is let go. */
export function mailLook(html: string, dark = false): MailLook {
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(html, "text/html");
  } catch {
    return { designed: true, bleed: false, html: null };
  }
  const body = doc.body;
  if (!body) return { designed: true, bleed: false, html: null };
  // The marks below are ours. A mail that brings its own would choose its colours or its padding for us.
  for (const el of Array.from(doc.querySelectorAll("[data-mail-keep],[data-mail-wrap],[data-mail-border],[data-mail-button]"))) {
    for (const a of ["data-mail-keep", "data-mail-wrap", "data-mail-border", "data-mail-button"]) el.removeAttribute(a);
  }
  const run = selectorRunner(doc);

  // What makes a mail designed is a painted page: a coloured background on the structure itself (the body, a
  // layout table, a cell that holds content), or a layout made of pictures. A button, a highlight, a row of
  // cells or one logo do not: a reply that quotes a calendar invite is still a letter.
  const STRUCTURE = /^(BODY|HTML|TABLE|TBODY|TR|TD|TH|CENTER|DIV|SECTION|ARTICLE|HEADER|FOOTER)$/;
  /** A cell or block that only wraps one short link is a button, whatever tag it is. */
  const isButton = (el: Element) => (el.textContent ?? "").trim().length <= 48 && !!el.querySelector("a") && el.querySelectorAll("p,br,table,img").length === 0;
  const structural = (el: Element) => STRUCTURE.test(el.tagName) && !insideHidden(el) && !isButton(el) && (el.tagName === "BODY" || el.tagName === "HTML" || (el.textContent ?? "").trim().length > 48 || !!el.querySelector("table,img"));

  let paintedPage = false;
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>("[style],[bgcolor],[background]"))) {
    const bg = backgroundOf(el.getAttribute("style") ?? "");
    const painted = bg.image || el.hasAttribute("background") || !blankBackground(bg.color) || !blankBackground(parseColor(el.getAttribute("bgcolor")));
    if (painted && structural(el)) { paintedPage = true; break; }
  }
  if (!paintedPage) {
    // A stylesheet rule only counts when it paints something structural that is really in the mail.
    outer: for (const st of Array.from(doc.querySelectorAll("style"))) {
      const css = stripDarkMedia(st.textContent ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const m of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
        const bg = backgroundOf(m[2]!);
        if (!bg.image && blankBackground(bg.color)) continue;
        for (const sel of m[1]!.split(",")) {
          const selector = sel.trim();
          if (!selector || /:(hover|active|focus|visited)/i.test(selector)) continue;
          const hits = run(selector);
          if (hits === null) break outer;
          if (hits.some(structural)) { paintedPage = true; break outer; }
        }
      }
    }
  }
  // Pictures make a layout when there are several of them, or one is as wide as a column.
  const pictures = Array.from(doc.querySelectorAll("img")).filter((img) => {
    if (insideHidden(img)) return false;
    const w = attrNumber(img, "width"), h = attrNumber(img, "height");
    return !((w !== null && w <= 24) || (h !== null && h <= 24));
  });
  const pictureLayout = pictures.length >= 3 || pictures.some((img) => (attrNumber(img, "width") ?? 0) >= 400);

  if (paintedPage || pictureLayout) {
    // The body's own colour fills the frame, so no white edge shows under a short painted mail.
    let paint: string | null = null;
    for (const el of [body, doc.documentElement]) {
      const c = backgroundOf(el.getAttribute("style") ?? "").color ?? parseColor(el.getAttribute("bgcolor"));
      if (c && !blankBackground(c)) { paint = `rgb(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)})`; break; }
    }
    return { designed: true, bleed: paintedPage, html: null, paint };
  }

  // Simple mail. Take out what fights the page: blank backgrounds, and inks that are just "black" or "grey".
  // A small coloured patch (a button, a highlight) keeps its colour and the ink that was chosen for it.
  const keepsInk = (el: Element) => !!el.closest("[data-mail-keep]");
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>("[style],[bgcolor]"))) {
    const bg = backgroundOf(el.getAttribute("style") ?? "");
    const fill = bg.color && !blankBackground(bg.color) ? bg.color : parseColor(el.getAttribute("bgcolor"));
    if (!(bg.image || !blankBackground(bg.color) || !blankBackground(fill))) continue;
    el.setAttribute("data-mail-keep", "");
    // A patch keeps the ink chosen for it. One that chose none would take the page's ink, which on the dark
    // page is light: a light patch (a yellow highlight) gets dark ink, a dark patch gets white.
    const style = el.getAttribute("style") ?? "";
    if (fill && !/(^|;)\s*color\s*:/i.test(style) && !el.hasAttribute("color")) {
      el.setAttribute("style", `${style.replace(/;?\s*$/, "")}${style.trim() ? ";" : ""}color:${luminance(fill) >= 0.6 ? "#1a1917" : "#ffffff"}`);
    }
  }
  // Cells that only wrap the letter stop pushing it in. A cell in a row of several, or one with a border
  // (a card), keeps the padding that makes it readable.
  const BORDER = /(^|;)\s*border(-(top|left|right|bottom))?\s*:(?!\s*(0|none))/i;
  // Borders that come from the mail's stylesheet count too.
  for (const st of Array.from(doc.querySelectorAll("style"))) {
    const css = stripDarkMedia(st.textContent ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const m of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
      if (!BORDER.test(m[2]!)) continue;
      for (const sel of m[1]!.split(",")) {
        const hits = run(sel.trim());
        if (hits === null) break;
        for (const el of hits) el.setAttribute("data-mail-border", "");
      }
    }
  }
  const bordered = (el: Element | null) => !!el && (el.hasAttribute("data-mail-border") || BORDER.test(el.getAttribute("style") ?? "") || (attrNumber(el, "border") ?? 0) > 0);
  for (const td of Array.from(doc.querySelectorAll("td,th"))) {
    const row = td.parentElement;
    const cells = row ? Array.from(row.children).filter((c) => /^(TD|TH)$/.test(c.tagName)).length : 1;
    // A button's label never breaks inside a word ("Ye s"); every other cell may break a long address to fit.
    if (isButton(td)) td.setAttribute("data-mail-button", "");
    if (cells !== 1 || td.hasAttribute("data-mail-keep") || isButton(td)) continue;
    // Anything inside a bordered box is that box's own layout: leave it alone.
    let boxed = false;
    for (let n: Element | null = td; n && n !== body; n = n.parentElement) if (bordered(n)) { boxed = true; break; }
    if (!boxed) td.setAttribute("data-mail-wrap", "");
  }
  // A table set to a fixed width (a 600px letter) runs past a narrow reader; `max-width` does not hold a table
  // that has a width of its own, so a wide fixed width becomes the column's width.
  for (const t of Array.from(doc.querySelectorAll("table[width]"))) {
    const w = attrNumber(t, "width");
    if (w !== null && w >= 320 && !/%/.test(t.getAttribute("width") ?? "")) t.setAttribute("width", "100%");
  }
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>("[style],[bgcolor],[color],[text],[face]"))) {
    const keep = keepsInk(el);
    if (!el.hasAttribute("data-mail-keep")) el.removeAttribute("bgcolor");
    el.removeAttribute("text");
    el.removeAttribute("face");
    const attrInk = parseColor(el.getAttribute("color"));
    if (!keep && attrInk && neutral(attrInk)) el.removeAttribute("color");
    else if (!keep && attrInk && dark && luminance(attrInk) < 0.5) el.setAttribute("color", liftForDark(attrInk));
    const style = el.getAttribute("style");
    if (!style) continue;
    const kept: string[] = [];
    // True when the element sets a size of its own that is not body text (a heading, small print).
    const sizes = Array.from(style.matchAll(/(?:^|;)\s*font-size\s*:\s*([\d.]+)(px|pt)/gi)).map((m) => Number(m[1]) * (m[2]!.toLowerCase() === "pt" ? 4 / 3 : 1));
    const ownSize = sizes.some((px) => px > 0 && (px < 12.5 || px > 16.5));
    for (const decl of style.split(";")) {
      const i = decl.indexOf(":");
      if (i < 0) continue;
      const prop = decl.slice(0, i).trim().toLowerCase();
      const value = decl.slice(i + 1).trim();
      if ((prop === "background" || prop === "background-color") && !el.hasAttribute("data-mail-keep")) continue;
      // The letter is set in the app's own type: its face, its reading size, its leading.
      if (prop === "font-family") { if (/mono|courier|consolas|menlo/i.test(value)) kept.push(`${prop}:${value}`); continue; }
      if (prop === "font") continue;
      if ((prop === "width" || prop === "min-width") && /px\b/i.test(value) && Number.parseFloat(value) >= 320) { kept.push("max-width:100%"); if (el.tagName === "TABLE") kept.push("width:100%"); continue; }
      if (prop === "font-size") {
        const px = /pt\b/i.test(value) ? Number.parseFloat(value) * (4 / 3) : /px\b/i.test(value) ? Number.parseFloat(value) : null;
        if (px !== null && px >= 12.5 && px <= 16.5) { kept.push("font-size:var(--mail-size)"); continue; }
      }
      // Leading follows only where the size does: a heading keeps the leading it was given.
      if (prop === "line-height" && !ownSize) {
        const px = /px\b/i.test(value) ? Number.parseFloat(value) : null;
        if (px !== null && px >= 16 && px <= 28) { kept.push("line-height:var(--mail-leading)"); continue; }
      }
      if (prop === "color" && !keep) {
        const c = parseColor(value);
        if (!c) continue;
        if (neutral(c)) {
          // Black-ish text takes the page's ink; grey text takes its quiet ink.
          const l = luminance(c);
          if (l >= 0.4 && l < 0.8) kept.push("color:var(--mail-mute)");
          continue;
        }
        if (dark && luminance(c) < 0.5) { kept.push(`color:${liftForDark(c)}`); continue; }
      }
      // A hairline drawn in near-white or near-black would vanish on one of the two pages.
      if (/^border(-(top|left|right|bottom))?(-color)?$/.test(prop)) {
        const token = value.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/i)?.[0] ?? null;
        const c = parseColor(token);
        if (token && c && neutral(c)) { kept.push(`${prop}:${value.replace(token, "var(--mail-line)")}`); continue; }
      }
      kept.push(`${prop}:${value}`);
    }
    if (kept.length) el.setAttribute("style", kept.join(";"));
    else el.removeAttribute("style");
  }
  // Only the HTML stylesheets come back, and never with a `</style` inside: an SVG <style> can carry an encoded
  // `</style><…>` that would turn back into live markup once this is serialized and parsed again.
  const styles = Array.from(doc.querySelectorAll("style")).filter((st) => st.namespaceURI === "http://www.w3.org/1999/xhtml").map((st) => {
    const css = stripDarkMedia(st.textContent ?? "").replace(/(^|[{;\s])(?:background(?:-color)?|color|font-family|font)\s*:[^;}]*;?/gi, "$1").replace(/<\/?style/gi, "");
    return `<style>${css}</style>`;
  }).join("");
  for (const st of Array.from(body.querySelectorAll("style"))) st.remove();
  return { designed: false, bleed: false, html: styles + body.innerHTML };
}

/** Kept for callers that only ask the question. */
export const isDesignedMail = (html: string) => mailLook(html).designed;

/** The app's own type, handed to the frame so a letter is set in the same face and size as everything around it. */
export interface MailType { family: string; size: string; faces: string; origin: string }
const SYSTEM_TYPE: MailType = { family: '-apple-system,BlinkMacSystemFont,"Inter",Segoe UI,Roboto,Helvetica,Arial,sans-serif', size: "14px", faces: "", origin: "" };

/**
 * The frame's `font-src`: exactly the font files the app's own @font-face rules name, nothing else. The frame shares
 * the app's origin (`allow-same-origin`, so its height can be read), so a whole-origin `font-src` would let mail CSS
 * point an @font-face at any app address and have the browser fetch it with the session cookie, images blocked or
 * not. Full URLs match only that path. `'none'` when the app loaded no face of its own.
 */
export function fontSources(faces: string, origin: string): string {
  if (!origin) return "'none'";
  const urls = new Set<string>();
  for (const m of faces.matchAll(/url\("([^"]+)"\)/g)) {
    let u: URL;
    try { u = new URL(m[1]!); } catch { continue; }
    if (u.origin !== origin) continue;
    // Only plain path characters: nothing that could end the source list or the meta attribute.
    if (!/^[A-Za-z0-9/._~%@+-]+$/.test(u.pathname)) continue;
    urls.add(`${u.origin}${u.pathname}`);
  }
  return urls.size ? [...urls].join(" ") : "'none'";
}

let facesCache: { family: string; css: string } | null = null;
/** The @font-face rules the page loaded for its text face, with absolute addresses, so the frame can load the same files. */
export function appFontFaces(family: string): string {
  const first = family.split(",")[0]!.trim().replace(/^["']|["']$/g, "");
  if (facesCache?.family === first) return facesCache.css;
  const out: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const st = rule.style;
      if (st.getPropertyValue("font-family").trim().replace(/^["']|["']$/g, "") !== first) continue;
      const src = st.getPropertyValue("src").replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (_, _q: string, u: string) => {
        try { return `url("${new URL(u, sheet.href ?? document.baseURI).href}")`; } catch { return `url("${u}")`; }
      });
      const decl = (name: string) => { const v = st.getPropertyValue(name); return v ? `${name}:${v};` : ""; };
      out.push(`@font-face{font-family:"${first}";${decl("font-style")}${decl("font-weight")}${decl("font-stretch")}${decl("unicode-range")}font-display:swap;src:${src}}`);
    }
  }
  facesCache = { family: first, css: out.join("\n") };
  return facesCache.css;
}

/** Where a message's pictures come from when images are on: the app's own image route for that message, and nothing else. */
export interface MailImageSource { mailboxId: string; messageId: string; origin: string }

/** The route prefix the frame's img-src allows, `<origin>/api/v1/mailboxes/<id>/messages/<message>/images/`, or null. */
export function imageRouteSource(src: MailImageSource | null | undefined): string | null {
  if (!src?.origin) return null;
  let o: URL;
  try { o = new URL(src.origin); } catch { return null; }
  const path = mailImagePath(src.mailboxId, src.messageId, 0).replace(/0$/, "");
  // Only plain path characters: nothing that could end the source list or the meta attribute.
  if (!/^[A-Za-z0-9/._~%@+-]+$/.test(path)) return null;
  return `${o.origin}${path}`;
}

/** Every remote picture of the message pointed at the app's route; tracking pixels become a blank 1x1. */
export function routeImages(html: string, src: MailImageSource): string {
  const base = imageRouteSource(src);
  if (!base) return html;
  return rewriteMailImages(html, (ref) => `${base}${ref.n}`);
}

export function frameDocument(html: string, images: boolean, page: { ink: string; mute: string; dark: boolean } | null, pad = false, type: MailType = SYSTEM_TYPE, paint: string | null = null, imageSrc: string | null = null): string {
  // With images on, only the app's image route for this message (plus inline data and cid parts): the browser
  // never contacts the sender's server.
  const csp = `default-src 'none'; img-src ${images && imageSrc ? `${imageSrc} data: cid:` : "data: cid:"}; style-src 'unsafe-inline'; font-src ${fontSources(type.faces, type.origin)}; frame-src 'none'; form-action 'none'`;
  const body = images ? scrub(html) : withPlaceholders(scrub(html));
  // `page` is set for simple mail: the frame is see-through, the text takes the reader's ink, and the
  // layout tables a mail tool wrapped around a letter stop pushing it in from the edge. Simple mail has no columns
  // (two filled cells in a row make it designed), so a cell's padding is only wrapper space, on every side.
  const base = page
    ? `:root{color-scheme:${page.dark ? "dark" : "light"};--mail-mute:${page.mute};--mail-line:${page.dark ? "rgba(255,255,255,.16)" : "rgba(0,0,0,.12)"};--mail-size:${type.size};--mail-leading:1.6}
html,body{margin:0!important;padding:0!important;background:transparent!important;color:${page.ink}}
body{font-family:${type.family}!important;font-size:var(--mail-size);line-height:var(--mail-leading)}
pre,code,kbd,samp,tt{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
a{color:inherit;text-decoration:underline;text-decoration-color:${page.dark ? "rgba(255,255,255,.35)" : "rgba(0,0,0,.3)"};text-underline-offset:2px}
a:hover{text-decoration-color:currentColor}
table{max-width:100%!important;margin-left:0!important;margin-right:auto!important}
td[data-mail-wrap],th[data-mail-wrap]{padding:0!important}
td,th{overflow-wrap:anywhere!important}
td[data-mail-button],th[data-mail-button]{overflow-wrap:normal!important;white-space:nowrap}
body>div,body>center,body>table{max-width:46em!important}
body>div,body>div>div,body>div>div>div,body>center,body>center>div,body>table{margin-left:0!important;margin-right:auto!important;padding-left:0!important;padding-right:0!important}
center{text-align:left!important}
hr{border:0;border-top:1px solid ${page.dark ? "rgba(255,255,255,.14)" : "rgba(0,0,0,.1)"}}
img[data-blocked]{background:${page.dark ? "rgba(255,255,255,.1)" : "#e9e7e2"};border-radius:4px;object-fit:cover;max-height:280px;min-width:16px;min-height:16px}
blockquote{border-left:2px solid ${page.dark ? "rgba(255,255,255,.18)" : "#e5e2db"};margin:0;padding-left:12px;color:var(--mail-mute)}`
    : `:root{color-scheme:light only}
html,body{margin:0;padding:0;background:#fff;color:#1a1917}
${paint ? `html{background:${paint}}` : ""}

a{color:#1d4ed8}
img[data-blocked]{background:#e9e7e2;border-radius:4px;object-fit:cover;max-height:280px;min-width:16px;min-height:16px}
blockquote{border-left:2px solid #e5e2db;margin:0;padding-left:12px;color:#6b675f}`;
  // Designed mail: our defaults come first, so its own stylesheet wins. Simple mail: ours come last, so
  // the page's ink and edge win over whatever the mail tool wrote.
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>
${type.faces}
${page ? "" : base}
body{font:${type.size}/1.6 ${type.family};overflow-wrap:anywhere}
td,th{overflow-wrap:normal;word-break:normal}
img{max-width:100%;height:auto}
</style></head><body>${body}${page ? `<style>\n${base}\n</style>` : pad ? "<style>html body{padding:20px 24px!important;margin:0!important}</style>" : ""}</body></html>`;
}

export function EmailBody({ text, html, className, showImages = true, source }: { text: string; html?: string | null; className?: string; showImages?: boolean; source?: { mailboxId: string; messageId: string } }) {
  if (html && /<[a-z][\s\S]*>/i.test(html)) return <HtmlFrame html={html} className={className} defaultImages={showImages} source={source} />;
  return <PlainText text={text} className={className} />;
}

function HtmlFrame({ html: raw, className, defaultImages, source }: { html: string; className?: string; defaultImages: boolean; source?: { mailboxId: string; messageId: string } }) {
  const [images, setImages] = useState(defaultImages);
  // Pictures go through the app's route, on the app's own origin. Without a message to name, they stay blocked.
  const imageSrc = useMemo(() => (source ? imageRouteSource({ ...source, origin: window.location.origin }) : null), [source?.mailboxId, source?.messageId]);
  const showing = images && !!imageSrc;
  const html = useMemo(() => (showing ? routeImages(raw, { ...source!, origin: window.location.origin }) : raw), [raw, showing, source?.mailboxId, source?.messageId]);
  useEffect(() => setImages(defaultImages), [defaultImages]);
  const [height, setHeight] = useState(120);
  const ref = useRef<HTMLIFrameElement>(null);
  const hasRemoteImages = useMemo(() => /<img\b[^>]*src\s*=\s*["']?(https?:|\/\/)/i.test(raw), [raw]);
  // Simple mail follows the theme. The inks are read from the page, so the frame and the text around it match.
  const [theme] = useTheme();
  const dark = resolvedDark(theme);
  const look = useMemo(() => mailLook(html, dark), [html, dark]);
  const designed = look.designed;
  const wrap = useRef<HTMLDivElement>(null);
  const mute = useRef<HTMLSpanElement>(null);
  const [inks, setInks] = useState<{ ink: string; mute: string } | null>(null);
  // The app's text face and reading size, read off the page (Settings, Size changes it), so mail is set like the rest.
  const [type, setType] = useState<MailType | undefined>(undefined);
  useEffect(() => {
    if (!wrap.current) return;
    const probe = mute.current ? getComputedStyle(mute.current) : null;
    if (probe) {
      const family = probe.fontFamily;
      const next: MailType = { family, size: `${Number.parseFloat(probe.fontSize) || 14}px`, faces: appFontFaces(family), origin: window.location.origin };
      setType((t) => (t && t.family === next.family && t.size === next.size && t.faces === next.faces ? t : next));
    }
    if (designed) return;
    const ink = getComputedStyle(wrap.current).color;
    setInks({ ink, mute: probe ? probe.color : ink });
  }, [designed, dark]);
  const doc = useMemo(
    () => designed
      ? frameDocument(html, showing, null, !look.bleed, type, look.paint ?? null, imageSrc)
      : frameDocument(look.html ?? html, showing, { ink: inks?.ink ?? (dark ? "#ecebe8" : "#1a1917"), mute: inks?.mute ?? (dark ? "#a3a19b" : "#6b675f"), dark }, false, type, null, imageSrc),
    [html, look, showing, designed, inks, dark, type, imageSrc],
  );

  const measure = () => {
    const d = ref.current?.contentDocument;
    if (!d) return;
    quietBroken(d, measure);
    const h = Math.max(d.documentElement?.scrollHeight ?? 0, d.body?.scrollHeight ?? 0);
    if (h > 0) setHeight(Math.min(h + 2, 20000));
  };
  useEffect(() => {
    const t = setTimeout(measure, 50);
    const t2 = setTimeout(measure, 600);
    return () => { clearTimeout(t); clearTimeout(t2); };
  }, [doc]);

  return (
    <div ref={wrap} className={cn("flex flex-col gap-2 text-foreground", className)}>
      <span ref={mute} aria-hidden className="hidden font-sans text-sm text-muted-foreground" />
      {hasRemoteImages && !showing && imageSrc && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-faint px-3 py-1.5 text-11 text-muted-foreground">
          <span>Images are blocked, so tracking pixels do not fire.</span>
          <button type="button" className="font-medium text-foreground underline-offset-2 hover:underline" onClick={() => setImages(true)}>Show images</button>
        </div>
      )}
      <iframe
        ref={ref}
        title="Email"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={doc}
        onLoad={measure}
        style={{ height }}
        data-mail={designed ? "designed" : "simple"}
        className={designed ? "w-full rounded-lg bg-white ring-1 ring-black/5 dark:ring-white/10" : "w-full bg-transparent"}
        scrolling="auto"
      />
    </div>
  );
}

/** How long a refused picture waits before its one quiet retry: the route's Retry-After on a 429. */
export const IMAGE_RETRY_MS = 30_000;

/**
 * A picture the route could not serve (a 404: gone, not a picture, refused; or a 429 when the mailbox used its minute)
 * shows no broken-image glyph. The frame has no scripts, but it shares the app's origin, so the app looks in after
 * load. A picture on the route is hidden and asked for once more after IMAGE_RETRY_MS (a 404 answers from the
 * browser's cache, a 429 is not cached so it really retries); after that it, and anything else that failed, becomes
 * the quiet placeholder when it has a size of its own, or folds away.
 * No loop: this only touches pictures that failed and are not yet marked, the placeholder is a data: URI that
 * cannot fail, nothing here observes size, and `changed` (a measure) runs only on an error or a finished retry.
 */
function quietBroken(d: Document, changed?: () => void) {
  // A lazy picture can fail after load: listen once per frame document.
  const marked = d as Document & { __quietBroken?: boolean };
  if (!marked.__quietBroken) {
    marked.__quietBroken = true;
    d.addEventListener("error", (e) => { if (e.target instanceof d.defaultView!.HTMLImageElement) { quietBroken(d, changed); changed?.(); } }, true);
  }
  for (const img of Array.from(d.images)) {
    const src = img.getAttribute("src") ?? "";
    if (img.hasAttribute("data-quiet") || !img.complete || img.naturalWidth > 0 || !src) continue;
    if (/^data:/.test(src)) continue;
    img.setAttribute("data-quiet", "");
    if (/\/images\/\d+$/.test(src) && !img.hasAttribute("data-retried")) {
      img.setAttribute("data-retried", "");
      img.style.setProperty("display", "none", "important");
      d.defaultView?.setTimeout(() => {
        if (!img.isConnected) return;
        img.removeAttribute("data-quiet");
        img.style.removeProperty("display");
        img.addEventListener("load", () => changed?.(), { once: true });
        img.setAttribute("src", src);
      }, IMAGE_RETRY_MS);
      continue;
    }
    img.removeAttribute("alt");
    const w = Number.parseInt(img.getAttribute("width") ?? "", 10), h = Number.parseInt(img.getAttribute("height") ?? "", 10);
    if (w > 3 && h > 3) {
      img.setAttribute("src", PLACEHOLDER);
      img.setAttribute("data-blocked", "");
    } else {
      img.style.setProperty("display", "none", "important");
    }
  }
}

const URL_RE = /https?:\/\/[^\s<>()"']+/g;

const NAMED: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", zwnj: "", zwj: "", shy: "", ensp: " ", emsp: " ", thinsp: " ", hairsp: "", mdash: ",", ndash: ",", hellip: "…", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', copy: "©", reg: "®", trade: "™" };

/** Text that came from HTML can carry entities, a stray doctype and leftover tags. */
function decodeEntities(text: string): string {
  return text
    .replace(/<!doctype[^>]*>/gi, "")
    .replace(/<[a-z\/!][^>]*>/gi, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => {
      const cp = parseInt(h, 16);
      return cp === 0x200c || cp === 0x200d || cp === 0xad || cp === 0x200a ? "" : String.fromCodePoint(cp);
    })
    .replace(/&#(\d+);/g, (_, d: string) => {
      const cp = Number(d);
      return cp === 0x200c || cp === 0x200d || cp === 0xad || cp === 0x200a ? "" : String.fromCodePoint(cp);
    })
    .replace(/&([a-z]+);/gi, (m, name: string) => (name.toLowerCase() in NAMED ? NAMED[name.toLowerCase()]! : m))
    .replace(/[\u200b\u200c\u200d\u2060\ufeff\u00ad]/g, "");
}

function tidy(text: string): string {
  return decodeEntities(text)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\u00a0]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\s*\n|\n\s*$/g, "")
    .trim();
}

function shortUrl(u: string): string {
  try {
    const url = new URL(u);
    const path = url.pathname.length > 24 ? `${url.pathname.slice(0, 24)}…` : url.pathname;
    return `${url.host}${path === "/" ? "" : path}${url.search ? "…" : ""}`;
  } catch {
    return u.length > 48 ? `${u.slice(0, 48)}…` : u;
  }
}

function PlainText({ text, className }: { text: string; className?: string }) {
  const parts = useMemo(() => {
    const out: (string | { url: string })[] = [];
    const t = tidy(text);
    let last = 0;
    for (const m of t.matchAll(URL_RE)) {
      const i = m.index ?? 0;
      if (i > last) out.push(t.slice(last, i));
      out.push({ url: m[0] });
      last = i + m[0].length;
    }
    if (last < t.length) out.push(t.slice(last));
    return out;
  }, [text]);
  return (
    <p className={cn("whitespace-pre-wrap break-words font-sans text-sm leading-[1.6]", className)}>
      {parts.map((p, i) =>
        typeof p === "string" ? (
          <span key={i}>{p}</span>
        ) : (
          <a key={i} href={p.url} target="_blank" rel="noreferrer noopener" title={p.url} className="text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground">
            {shortUrl(p.url)}
          </a>
        ),
      )}
    </p>
  );
}

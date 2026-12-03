// Regenerates every image in the README from the running Acme sample.
//
//   REMAIL_URL=http://localhost:5185 [PLAYWRIGHT_DIR=<folder with playwright-core>] node docs/readme/shoot.mjs
//
// Run it against your own copy (its own REMAIL_HOME and ports), on a fresh sample: it opens the sample
// itself and waits for sorting and the sample hand-offs. Shots are 1280 wide at 2x, saved as WebP when
// cwebp is on PATH (else PNG), and must stay under 400 KB. The Next loop is an animated WebP made with
// img2webp when it is installed. Nothing here sends mail: the sample answers every call from fixtures.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const BASE = process.env.REMAIL_URL ?? "http://localhost:5185";
// PLAYWRIGHT_DIR wins; else the first of these folders that exists.
const PW = process.env.PLAYWRIGHT_DIR ?? ["/tmp/tc-shots/node_modules/playwright-core"].find((d) => fs.existsSync(d));
if (!PW) { console.error("Set PLAYWRIGHT_DIR to a folder that holds playwright-core."); process.exit(2); }
const require = createRequire(`${PW}/`);
const { chromium } = fs.existsSync(`${PW}/package.json`) ? require(PW) : require(`${PW}/playwright-core`);
const OUT = path.dirname(fileURLToPath(import.meta.url));
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "remail-readme-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const has = (bin) => { try { execFileSync("which", [bin], { stdio: "ignore" }); return true; } catch { return false; } };
const WEBP = has("cwebp");
const LIMIT = 400 * 1024;
const made = [];

/** PNG from Playwright, then WebP at a quality that fits under the limit. */
function save(png, name) {
  if (!WEBP) {
    const out = path.join(OUT, `${name}.png`);
    fs.copyFileSync(png, out);
    made.push(out);
    return;
  }
  const out = path.join(OUT, `${name}.webp`);
  for (const q of [82, 72, 62, 52]) {
    execFileSync("cwebp", ["-quiet", "-q", String(q), "-m", "6", png, "-o", out]);
    if (fs.statSync(out).size < LIMIT) break;
  }
  made.push(out);
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
let state;

for (const theme of ["dark", "light"]) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: theme, timezoneId: "America/Los_Angeles", storageState: state });
  await ctx.addInitScript((t) => { try { localStorage.setItem("remail.theme", t); localStorage.setItem("remail.chat.open", "0"); } catch {} }, theme);
  const page = await ctx.newPage();
  const api = async (p) => (await ctx.request.get(`${BASE}/api/v1${p}`)).json();
  const go = async (p, wait = 1200) => { await page.goto(BASE + p); await page.waitForLoadState("domcontentloaded"); await sleep(wait); };
  const shot = async (name, opts = {}) => {
    const png = path.join(TMP, `${name}.png`);
    if (opts.locator) await opts.locator.screenshot({ path: png });
    else await page.screenshot({ path: png, clip: opts.clip });
    save(png, name);
  };

  // The sample: one session for both themes, sorted and with its hand-offs in place.
  let me = await api("/me");
  if (!me.mailboxes?.length) {
    await go("/start", 1500);
    await page.getByRole("button", { name: /sample/i }).first().click();
    for (let i = 0; i < 120; i++) { me = await api("/me"); if (me.mailboxes?.length) break; await sleep(1000); }
  }
  const MB = me.mailboxes[0].id;
  // The README shows the product after its first run: tips off, so cards back from Remail lead Next
  // (docs/ONBOARDING.md holds them back until a person has handed one off).
  await page.request.post(`${BASE}/api/v1/onboarding`, { data: { tipsOff: true }, headers: { origin: BASE } });
  for (let i = 0; i < 120; i++) {
    const g = await api(`/mailboxes/${MB}/inbox?lane=goals`);
    const h = await api(`/mailboxes/${MB}/handoffs`);
    if ((g.rows?.length ?? 0) > 5 && (h.handoffs?.length ?? 0) >= 3) break;
    await sleep(1000);
  }
  state = await ctx.storageState();
  const id = (t) => `${MB}:${t}`;

  // Hero: the VIPs lane with Priya's term sheet open.
  await go(`/thread/${id("t01")}`, 1800);
  await shot(`hero-${theme}`);

  // Your order wins: the Settings list you drag your goals into.
  await go("/settings/goals", 1200);
  await shot(`order-settings-${theme}`, { clip: { x: 380, y: 20, width: 740, height: 580 } });
  // A loud stranger: the why line names no sender words.
  await go(`/thread/${id("t49")}`, 1500);
  await shot(`order-loud-${theme}`, { clip: { x: 600, y: 40, width: 680, height: 210 } });

  // Next: a hand-off that came back needing you (the answer box on the card), then a card with two answers.
  await go("/next", 1800);
  for (let i = 0; i < 12 && (await page.locator('[data-next-handoff="stuck"]').count()) === 0; i++) { await page.keyboard.press("j"); await sleep(500); }
  await shot(`next-${theme}`);
  await go("/next", 1500);
  for (let i = 0; i < 25; i++) {
    const sends = await page.locator("[data-next-options] [data-option]").filter({ hasText: /^.*Send/ }).count();
    if (sends >= 2) break;
    await page.keyboard.press("j");
    await sleep(500);
  }
  await shot(`two-answers-${theme}`);

  // Hand off: With Remail, and a thread that came back ready to send.
  await go("/with-remail", 1500);
  await shot(`handoff-${theme}`);

  // The morning brief.
  await go("/brief", 1800);
  await shot(`brief-${theme}`);

  // You stay in charge: the Filed list with its reasons.
  await go("/filed", 1500);
  await shot(`filed-${theme}`);

  await ctx.close();
}
// Next in motion (dark, last, since answering changes the sample): answer Remail on a returned hand-off,
// then Enter on a card with a draft only arms the send, and Esc takes it back. Nothing is sent.
if (has("img2webp")) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: "dark", timezoneId: "America/Los_Angeles", storageState: state });
  await ctx.addInitScript(() => { try { localStorage.setItem("remail.theme", "dark"); localStorage.setItem("remail.chat.open", "0"); } catch {} });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/next`); await sleep(1800);
  const frames = [];
  const frame = async (ms) => { const f = path.join(TMP, `f${frames.length}.png`); await page.screenshot({ path: f, clip: { x: 220, y: 0, width: 1060, height: 800 } }); frames.push([f, ms]); };
  for (let i = 0; i < 12 && (await page.locator('[data-next-handoff="stuck"]').count()) === 0; i++) { await page.keyboard.press("j"); await sleep(500); }
  await frame(1800);
  // The answer box takes focus when a card that needs you appears; click it so the loop never depends on that.
  await page.locator('[data-next-answer]').first().click();
  await sleep(300);
  await page.keyboard.type("Take the 24 months at $9,400.", { delay: 25 });
  await sleep(300); await frame(1600);
  await page.keyboard.press("Enter"); // answers and moves on
  await sleep(1500);
  for (let i = 0; i < 12 && (await page.locator("[data-next-options] [data-option]").filter({ hasText: /Send/ }).count()) === 0; i++) { await page.keyboard.press("j"); await sleep(500); }
  await frame(1400);
  await page.keyboard.press("Enter"); // Remail's pick on a draft only arms the send
  await sleep(700); await frame(2200);
  await page.keyboard.press("Escape"); // take it back
  await sleep(600); await frame(1400);
  const small = frames.map(([f, ms], i) => { const o = path.join(TMP, `s${i}.png`); execFileSync("sips", ["-Z", "1060", f, "--out", o], { stdio: "ignore" }); return [o, ms]; });
  const out = path.join(OUT, "next-loop.webp");
  const args = ["-loop", "0", "-lossy", "-q", "70"];
  for (const [f, ms] of small) args.push("-d", String(ms), f);
  execFileSync("img2webp", [...args, "-o", out], { stdio: "ignore" });
  made.push(out);
  await ctx.close();
}
await browser.close();

for (const f of made) {
  const kb = Math.round(fs.statSync(f).size / 1024);
  console.log(`${kb > 400 ? "OVER " : "ok   "}${path.basename(f)}  ${kb} KB`);
}
fs.rmSync(TMP, { recursive: true, force: true });

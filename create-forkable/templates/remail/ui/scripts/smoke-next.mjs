// Browser smoke for Next and two ways to answer, on a fresh Acme sample (a new browser session opens its own),
// in light and dark, at 1024, 1280 and 1536. Saves screenshots to docs/qa/next/. The sample replays recordings,
// so a send goes nowhere. Nothing here has run on a real grant.
// Run: REMAIL_UI=http://localhost:5183 PLAYWRIGHT_DIR=<playwright-core folder> node scripts/smoke-next.mjs [light,dark]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const BASE = (process.env.REMAIL_UI ?? "http://localhost:5180").replace(/\/$/, "");
const PW = process.env.PLAYWRIGHT_DIR ?? "/tmp/tc-shots/node_modules/playwright-core";
const require = createRequire(`${PW}/`);
const { chromium } = fs.existsSync(`${PW}/package.json`) ? require(PW) : require(`${PW}/playwright-core`);
const SHOTS = process.env.SHOTS ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docs/qa/next");
fs.mkdirSync(SHOTS, { recursive: true });
const themes = (process.argv[2] ?? "light,dark").split(",");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const failures = [];
async function check(theme, name, fn) {
  try { await fn(); pass++; console.log(`ok    [${theme}] ${name}`); }
  catch (e) { fail++; failures.push(`[${theme}] ${name}: ${String(e.message ?? e).split("\n")[0]}`); console.log(`FAIL  [${theme}] ${name}: ${String(e.message ?? e).split("\n")[0]}`); }
}
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch({ channel: "chrome", headless: true });

for (const theme of themes) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: theme, timezoneId: "Asia/Qatar" });
  await ctx.addInitScript((t) => { try { localStorage.setItem("remail.theme", t); localStorage.setItem("remail.chat.open", "0"); } catch {} }, theme);
  const page = await ctx.newPage();
  const api = async (p) => (await ctx.request.get(`${BASE}/api/v1${p}`)).json();
  const go = async (p, wait = 800) => { await page.goto(BASE + p); await page.waitForLoadState("domcontentloaded"); await sleep(wait); };
  const key = async (k, wait = 250) => { await page.keyboard.press(k); await sleep(wait); };
  const shot = async (name, w) => { if (w) { await page.setViewportSize({ width: w, height: 860 }); await sleep(300); } await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` }); };
  const cardId = async () => (await page.locator("[data-next-card]").first().getAttribute("data-next-card").catch(() => null)) ?? "";
  const sends = [];
  const rsvps = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/drafts\/[^/]+\/send$/.test(r.url())) sends.push(r.url());
    if (r.method() === "POST" && /\/rsvp$/.test(r.url())) rsvps.push(r.url());
  });

  // A fresh sample for this session.
  await go("/start", 1500);
  await page.getByRole("button", { name: /sample/i }).first().click();
  let me;
  for (let i = 0; i < 120; i++) { me = await api("/me"); if (me.mailboxes?.length) break; await sleep(1000); }
  // These checks are about Next and the inbox with first-run tips off; smoke-onboarding.mjs covers tips on (docs/ONBOARDING.md).
  await page.request.post(`${BASE}/api/v1/onboarding`, { data: { tipsOff: true }, headers: { origin: BASE } });
  const MB = me.mailboxes[0].id;
  // Wait for the first pass: two answers on at least three threads.
  let queue;
  for (let i = 0; i < 90; i++) {
    queue = await api(`/mailboxes/${MB}/next`);
    if (queue.cards?.filter((c) => c.draft?.options?.length === 2).length >= 3 && queue.cards.filter((c) => c.group === "handed_back").length >= 2) break;
    await sleep(1000);
  }
  const total = queue.cards.length;
  const idOf = (fixture) => queue.cards.find((c) => c.threadId.endsWith(`:${fixture}`))?.threadId;

  await check(theme, "G N opens Next from the inbox, and the sidebar shows its count", async () => {
    await go("/inbox/vip");
    const link = page.locator('nav[aria-label="Lanes"] a', { hasText: "Next" }).first();
    must(await link.isVisible(), "no Next item in the sidebar");
    must((await link.innerText()).includes(String(total)), `the count is not ${total}: ${await link.innerText()}`);
    await key("g", 100); await key("n", 900);
    must(new URL(page.url()).pathname === "/next", `G N went to ${page.url()}`);
  });

  await check(theme, "one card, with progress, two lines and numbered options", async () => {
    must(await page.locator("[data-next-card]").count() === 1, "not exactly one card");
    must(/^1 of \d+$/.test(await page.locator("[data-next-progress]").innerText()), "progress does not read 1 of N");
    must(await page.locator("[data-next-happened]").isVisible(), "no what-happened line");
    must(await page.locator("[data-next-options] [data-option]").count() >= 2, "fewer than two options");
    must(await page.locator("[data-next-options] [data-pick]").count() === 1, "not exactly one pick");
    await shot("card", 1280);
  });

  await check(theme, "a stuck card focuses its answer box; typed letters and digits go into it, never to the card", async () => {
    must(await page.locator('[data-next-handoff="stuck"]').count() === 1, "the first card is not the stuck hand-off");
    must(await page.evaluate(() => document.activeElement?.hasAttribute("data-next-answer")), "the answer box is not focused on arrival");
    must(await page.locator('[data-next-answer-keys="typing"]').count() === 1, "no 'Esc for keys' hint while typing");
    const here = await cardId();
    await page.keyboard.type("jk12e h", { delay: 30 }); await sleep(300);
    must(await cardId() === here, "a typed key moved or answered the card");
    must(await page.locator("[data-next-answer]").inputValue() === "jk12e h", `the box holds ${await page.locator("[data-next-answer]").inputValue()}`);
    must(!(await page.locator('[role="menu"]').count()), "a typed h opened Snooze");
    await page.locator("[data-next-answer]").fill("");
  });

  await check(theme, "Esc gives the keys back (hint says R to answer), and R takes them again", async () => {
    await key("Escape", 300);
    must(new URL(page.url()).pathname === "/next", "one Esc left Next");
    must(!(await page.evaluate(() => document.activeElement?.hasAttribute("data-next-answer"))), "still in the box");
    must(await page.locator('[data-next-answer-keys="card"]').count() === 1, "no 'R to answer' hint");
    await key("r", 300);
    must(await page.evaluate(() => document.activeElement?.hasAttribute("data-next-answer")), "R did not focus the box");
    await key("Escape", 300);
  });

  await check(theme, "J and K move without answering", async () => {
    const first = await cardId();
    await key("j", 400);
    const second = await cardId();
    must(second && second !== first, "J did not move");
    must((await page.locator("[data-next-progress]").innerText()).startsWith("2 of"), "progress did not follow");
    await key("k", 400);
    must(await cardId() === first, "K did not come back");
    // Back on the stuck card its box takes focus again; this check leaves it there for the next one.
    must(await page.evaluate(() => document.activeElement?.hasAttribute("data-next-answer")), "coming back to the stuck card did not focus its box");
  });

  await check(theme, "came back from Remail: a stuck card asks its question with an answer box, first in line", async () => {
    must(await page.locator('[data-next-handoff="stuck"]').count() === 1, "the first card is not the stuck hand-off");
    must(await page.locator("[data-next-answer]").count() === 1, "no answer box on the card");
    must((await page.locator("[data-next-options] [data-pick]").getAttribute("data-option")) === "answer", "Answer Remail is not the pick");
    must(await page.locator("[data-next-draft]").count() === 0, "a stuck card shows a draft");
    await shot("handoff-stuck", 1280);
  });

  await check(theme, "answering on the card moves to the next card", async () => {
    const here = await cardId();
    // The answer route is answered here, so no engine turn runs; the take-back below puts the thread back as it was.
    await page.route(/\/handoffs\/[^/]+\/answer$/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "x", state: "working" }) }));
    must(await page.evaluate(() => document.activeElement?.hasAttribute("data-next-answer")), "the answer box is not focused");
    await page.keyboard.type("Twelve months, please");
    await key("Enter", 1200);
    must(await cardId() !== here, "the card did not move on after answering");
    await page.unroute(/\/handoffs\/[^/]+\/answer$/);
    const list = await api(`/mailboxes/${MB}/handoffs`);
    const stuck = list.handoffs.find((h) => h.threadId === here);
    if (stuck) await ctx.request.post(`${BASE}/api/v1/mailboxes/${MB}/handoffs/${stuck.id}/cancel`);
  });

  await check(theme, "ready to send: option 1 arms Remail's draft, a second key would send it", async () => {
    const tariq = idOf("t19");
    for (let i = 0; i < total && (await cardId()) !== tariq; i++) await key("j", 150);
    must(await cardId() === tariq, "never reached the ready card");
    must(await page.locator('[data-next-handoff="ready_to_send"]').count() === 1, "no Ready to send block");
    const before = sends.length;
    await key("1", 500);
    must(await page.locator('[data-option="send-0"][data-armed]').count() === 1, "option 1 is not armed");
    const card = queue.cards.find((c) => c.threadId === tariq);
    must((await page.locator("[data-next-draft] [data-composer-text]").innerText()).trim() === card.draft.body.trim(), "the shown draft is not Remail's");
    must(sends.length === before, "one key sent it");
    await shot("handoff-ready", 1280);
    await key("Escape", 300);
  });

  await check(theme, "Shift H on a card opens the hand-off dialog with its suggested jobs", async () => {
    const victor = idOf("t03");
    for (let i = 0; i < total && (await cardId()) !== victor; i++) await key("j", 150);
    must(await page.locator('[data-option="handoff"]').count() === 1, "no Hand off option on the card");
    await key("Shift+H", 900);
    const dlg = page.locator('[role="dialog"]');
    must(await dlg.count() === 1 && /hand off/i.test(await dlg.innerText()), "the dialog did not open");
    await shot("handoff-dialog", 1280);
    await key("Escape", 500);
    must(await cardId() === victor, "Esc left the card");
  });

  await check(theme, "E is Done, and Z brings the card back", async () => {
    for (let i = 0; i < total && !(await page.locator('[data-option="done"]').count()); i++) await key("j", 150);
    const first = await cardId();
    await key("e", 600);
    must(await cardId() !== first, "E did not move on");
    await key("z", 1200);
    must(await cardId() === first, "Z did not bring it back");
  });

  // Walk to Riley's offsite question: two answers.
  const riley = idOf("t06");
  for (let i = 0; i < total && (await cardId()) !== riley; i++) await key("j", 150);
  await sleep(500);

  await check(theme, "two answers are options 1 and 2, the first is Remail's pick", async () => {
    must(await cardId() === riley, "never reached the offsite card");
    const opts = page.locator("[data-next-options] [data-option]");
    must((await opts.nth(0).getAttribute("data-option")) === "send-0" && (await opts.nth(1).getAttribute("data-option")) === "send-1", "options 1 and 2 are not the answers");
    must(await opts.nth(0).getAttribute("data-pick") !== null, "answer 1 is not the pick");
  });

  await check(theme, "one key never sends: 2 shows answer 2 in full and arms", async () => {
    const before = sends.length;
    const card = queue.cards.find((c) => c.threadId === riley);
    await key("2", 150);
    must(await page.locator('[data-option="send-1"][data-armed]').count() === 1, "answer 2 is not armed");
    const text = await page.locator("[data-next-draft] [data-composer-text]").innerText();
    must(text.trim() === card.draft.options[1].body.trim(), "the shown draft is not answer 2 in full");
    await key("Enter", 50); // inside the guard: ignored
    await sleep(600);
    must(sends.length === before, "Enter right after arming sent");
    await shot("armed", 1280);
    await shot("armed-1024", 1024);
    await shot("armed-1536", 1536);
    await page.setViewportSize({ width: 1280, height: 860 });
    await key("Escape", 300);
    must(await page.locator("[data-armed]").count() === 0, "Esc did not disarm");
    must(sends.length === before, "something was sent");
    must(new URL(page.url()).pathname === "/next", "Esc on an armed card left Next");
  });

  await check(theme, "the second deliberate key sends what is shown, once, and moves on", async () => {
    const before = sends.length;
    await key("1", 500);
    await key("Enter", 1500);
    must(sends.length === before + 1, `sent ${sends.length - before} times`);
    must(await cardId() !== riley, "the card did not move on after sending");
  });

  await check(theme, "O opens the Reader and Esc comes back to the same card", async () => {
    const here = await cardId();
    await key("o", 1200);
    must(new URL(page.url()).pathname.startsWith("/thread/"), `O went to ${page.url()}`);
    await key("Escape", 1000);
    must(new URL(page.url()).pathname === "/next", "Esc from the Reader did not return to Next");
    must(await cardId() === here, "back on a different card");
  });

  await check(theme, "an invite answer arms first, then goes on the second key", async () => {
    const invite = queue.cards.find((c) => c.row.invite?.state === "pending")?.threadId;
    must(invite, "the sample has no pending invite");
    for (let i = 0; i < total && (await cardId()) !== invite; i++) await key("j", 150);
    must(await cardId() === invite, "never reached the invite");
    const before = rsvps.length;
    await key("y", 600);
    must(rsvps.length === before, "Y alone sent the RSVP");
    must(await page.locator('[role="alertdialog"]').count() === 1, "no question before sending the answer");
    await key("Escape", 300);
    must(rsvps.length === before, "Esc sent it");
  });

  await check(theme, "open money from Other: Enter opens it, Esc comes back", async () => {
    const renewal = idOf("t51");
    must(renewal, "t51 is not in Next");
    for (let i = 0; i < total && (await cardId()) !== renewal; i++) await key("j", 150);
    must(await cardId() === renewal, "never reached the renewal");
    must((await page.locator("[data-next-options] [data-pick]").getAttribute("data-option")) === "open", "Open it is not the pick");
    must(await page.locator('[data-option="write"]').count() === 0, "a reply option on mail that owes none");
    await shot("money", 1280);
    await key("Enter", 1200);
    must(new URL(page.url()).pathname.startsWith("/thread/"), `Enter went to ${page.url()}`);
    await key("Escape", 1000);
    must(await cardId() === renewal, "not back on the renewal");
  });

  await check(theme, "a student asking for advice gets Let in as Remail's pick", async () => {
    const student = idOf("t36");
    for (let i = 0; i < total && (await cardId()) !== student; i++) await key("j", 150);
    must(await cardId() === student, "never reached the student's card");
    must((await page.locator("[data-next-options] [data-pick]").getAttribute("data-option")) === "let-in", "the pick is not Let in");
  });

  await check(theme, "the Reader switches between the two answers", async () => {
    const marcus = idOf("t02");
    await go(`/thread/${marcus}`, 1500);
    const seg = page.locator("[data-answers] [role=radiogroup] button");
    must(await seg.count() === 2, "no two-answer switch in the Reader");
    const card = queue.cards.find((c) => c.threadId === marcus);
    await seg.nth(1).click();
    await sleep(1200);
    const value = await page.locator('textarea[aria-label="Draft reply"]').inputValue();
    must(value.trim() === card.draft.options[1].body.trim(), "the reply box does not hold answer 2");
    await page.locator("[data-answers]").scrollIntoViewIfNeeded();
    await shot("reader-switch", 1280);
    await seg.nth(0).click();
    await sleep(800);
  });

  await check(theme, "the Cheatsheet lists Next's keys", async () => {
    await go("/next", 900);
    await key("?", 500);
    const sheet = page.locator('[role="dialog"]');
    must(/in next/i.test(await sheet.innerText()), "no In Next group");
    must(/G\s*N/.test((await sheet.innerText()).replace(/\n/g, " ")), "no G N");
    await key("Escape", 300);
  });

  await check(theme, "the end says what was handled", async () => {
    await go("/next", 900);
    for (let i = 0; i < total + 5; i++) {
      if (await page.locator("[data-next-end]").count()) break;
      const hasDone = await page.locator('[data-option="done"]').count();
      const takeBack = (await page.locator("[data-next-options] [data-option]").allInnerTexts()).findIndex((t) => /Take it back/.test(t));
      if (takeBack >= 0) await key(String(takeBack + 1), 900); // a hand-off that came back: give it back to the lane first
      else if (hasDone) await key("e", 350);
      else if (await page.locator('[data-option="screen-out"]').count()) await key(String((await page.locator("[data-next-options] [data-option]").allInnerTexts()).findIndex((t) => /Screen them out/.test(t)) + 1), 350);
      else await key("j", 200);
    }
    must(await page.locator("[data-next-end]").count() === 1, "never reached the end");
    const said = await page.locator("[data-next-handled]").innerText();
    must(/done without a reply/.test(said), `the end says "${said}"`);
    const working = (await api(`/mailboxes/${MB}/handoffs`)).working;
    const line = await page.locator("[data-next-with-remail]").count();
    must(working > 0 ? line === 1 && (await page.locator("[data-next-with-remail]").innerText()).includes(`${working} with Remail`) : line === 0, `with Remail: ${working}, line shown: ${line}`);
    await shot("end", 1280);
    if (line) { await page.locator("[data-next-with-remail]").click(); await sleep(800); must(new URL(page.url()).pathname === "/with-remail", "the line does not open With Remail"); await go("/next", 900); }
  });

  await check(theme, "Next on a phone fits", async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await key("z", 1200); // one card back to look at
    await shot("phone", undefined);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    must(!overflow, "the page scrolls sideways");
  });

  await ctx.close();
}

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log(`  ${f}`); process.exit(1); }

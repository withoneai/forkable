// Browser smoke for the composer (docs/COMPOSER.md): the Reader's reply, the reply on a Next card and Compose, in
// light and dark, on a fresh Acme sample (the browser session opens its own). Keys wherever a key exists; buttons
// that have no key (Rewrite, the answer switch, Cc Bcc, the paperclip) are clicked. Saves screenshots for review
// at 1280 and 390. The sample replays recordings, so nothing leaves. Nothing here has run on a real grant.
// Run: REMAIL_UI=http://localhost:5183 PLAYWRIGHT_DIR=<playwright-core folder> node scripts/smoke-composer.mjs [light,dark]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const BASE = (process.env.REMAIL_UI ?? "http://localhost:5180").replace(/\/$/, "");
const PW = process.env.PLAYWRIGHT_DIR ?? "/tmp/tc-shots/node_modules/playwright-core";
const require = createRequire(`${PW}/`);
const { chromium } = fs.existsSync(`${PW}/package.json`) ? require(PW) : require(`${PW}/playwright-core`);
const SHOTS = process.env.SHOTS ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docs/qa/composer");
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
  const go = async (p, wait = 1200) => { await page.goto(BASE + p); await page.waitForLoadState("domcontentloaded"); await sleep(wait); };
  const key = async (k, wait = 250) => { await page.keyboard.press(k); await sleep(wait); };
  const shot = async (name, w = 1280) => {
    await page.setViewportSize({ width: w, height: w < 600 ? 844 : 860 }); await sleep(350);
    await page.screenshot({ path: `${SHOTS}/${name}-${w}-${theme}.png` });
    if (w !== 1280) { await page.setViewportSize({ width: 1280, height: 860 }); await sleep(300); }
  };
  const posts = [];
  page.on("request", (r) => {
    if (r.method() === "POST" || r.method() === "PUT") posts.push({ method: r.method(), path: new URL(r.url()).pathname, body: (() => { try { return r.postDataJSON(); } catch { return null; } })() });
  });
  const since = (n) => posts.slice(n);
  const sends = () => posts.filter((p) => /\/drafts\/[^/]+\/send$|\/compose\/send$/.test(p.path));
  const reply = () => page.locator('textarea[aria-label="Draft reply"]');

  // A fresh sample for this session.
  await go("/start", 1500);
  await page.getByRole("button", { name: /sample/i }).first().click();
  let me;
  for (let i = 0; i < 120; i++) { me = await api("/me"); if (me.mailboxes?.length) break; await sleep(1000); }
  const MB = me.mailboxes[0].id;
  for (let i = 0; i < 90; i++) { const q = await api(`/mailboxes/${MB}/next`); if (q.cards?.filter((c) => c.draft?.options?.length === 2).length >= 3) break; await sleep(1000); }
  const T = (id) => `${MB}:${id}`;

  await check(theme, "the reply is one box: To chips, the body, one action row with Send and its key", async () => {
    await go(`/thread/${T("t03")}`, 1800);
    const box = page.locator('[data-composer="reply"]');
    must(await box.count() === 1, "no composer in the Reader");
    must(await box.locator('[data-recipients="to"]').innerText().then((t) => /victor@/i.test(t)), "To does not show the recipient");
    const primary = box.locator("[data-composer-primary]");
    must(/^Send/.test(await primary.innerText()) && /↵/.test(await primary.innerText()), `the primary says "${await primary.innerText()}"`);
    must(await box.locator('[data-recipients="cc"]').count() === 0, "Cc shows before it is used");
    await box.scrollIntoViewIfNeeded();
    await shot("reply");
    await shot("reply", 390);
  });

  await check(theme, "R writes in the box, the edit saves, and it is still there after another thread and a reload", async () => {
    await go(`/thread/${T("t03")}`, 1800);
    await key("r", 300);
    must(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")) === "Draft reply", "R did not put the caret in the reply");
    await page.keyboard.type(" Thanks again.");
    let saved = false;
    for (let i = 0; i < 20 && !saved; i++) { await sleep(250); saved = (await page.locator('[data-save-state="saved"]').count()) > 0; }
    must(saved, "the box never said Saved");
    await page.keyboard.press("Escape"); await sleep(200);
    await go(`/thread/${T("t05")}`, 1500);
    await go(`/thread/${T("t03")}`, 1500);
    must((await reply().inputValue()).includes("Thanks again."), "the edit is gone after another thread");
    await page.reload(); await sleep(2000);
    must((await reply().inputValue()).includes("Thanks again."), "the edit is gone after a reload");
  });

  await check(theme, "the box grows with the text and stops at its ceiling", async () => {
    const before = (await reply().boundingBox()).height;
    await reply().focus();
    await page.keyboard.press("End");
    for (let i = 0; i < 30; i++) await page.keyboard.press("Enter");
    await sleep(300);
    const after = (await reply().boundingBox()).height;
    must(after > before + 60, `it did not grow (${before} to ${after})`);
    must(after <= 860 * 0.46, `it grew past its ceiling (${after}px)`);
    for (let i = 0; i < 30; i++) await page.keyboard.press("Backspace");
    await sleep(900);
  });

  await check(theme, "Rewrite opens its field in place; Esc folds it away and the caret goes back to the reply", async () => {
    await page.locator("[data-rewrite-open]").click(); await sleep(250);
    must(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")) === "Rewrite instruction", "the instruction field does not have the caret");
    await shot("rewrite-open");
    await key("Escape", 250);
    must(await page.locator("[data-rewrite]").count() === 0, "Esc did not fold the field away");
    must(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")) === "Draft reply", "the caret did not go back to the reply");
    must(new URL(page.url()).pathname.startsWith("/thread/"), "Esc in the field left the thread");
  });

  await check(theme, "Rewrite with an instruction sends it and folds the field when it comes back", async () => {
    const n = posts.length;
    await page.locator("[data-rewrite-open]").click(); await sleep(250);
    await page.keyboard.type("Shorter.");
    await key("Enter", 300);
    let done = false;
    for (let i = 0; i < 40 && !done; i++) { await sleep(250); done = (await page.locator("[data-rewrite]").count()) === 0; }
    const call = since(n).find((p) => /\/threads\/[^/]+\/draft$/.test(p.path));
    must(call && call.body?.instructions === "Shorter.", `the rewrite call was ${JSON.stringify(call)}`);
    must(done, "the field did not fold after the rewrite");
  });

  await check(theme, "two answers: the switch shows the other answer in the same box", async () => {
    await go(`/thread/${T("t02")}`, 1800);
    const thread = await api(`/mailboxes/${MB}/threads/${encodeURIComponent(T("t02"))}`);
    const seg = page.locator("[data-answers] [role=radiogroup] button");
    must(await seg.count() === 2, "no two-answer switch");
    await page.locator("[data-answers]").scrollIntoViewIfNeeded();
    await shot("two-answers");
    await seg.nth(1).click(); await sleep(1200);
    must((await reply().inputValue()).trim() === thread.draft.options[1].body.trim(), "the box does not hold answer 2");
    await seg.nth(0).click(); await sleep(900);
  });

  await check(theme, "the paperclip says plainly that attachments cannot be added", async () => {
    await page.locator('[data-composer="reply"] [data-attach]').click(); await sleep(250);
    must(/cannot attach files yet/.test(await page.locator("[data-attach-note]").innerText()), "no plain note on attachments");
    await page.locator('[data-composer="reply"] [data-attach]').click(); await sleep(200);
  });

  await check(theme, "a save that fails says Could not save, and Retry saves it", async () => {
    await go(`/thread/${T("t05")}`, 1800);
    const fail500 = (route) => route.request().method() === "PUT" ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "smoke", message: "Stopped by the smoke test." } }) }) : route.continue();
    await page.route(/\/drafts\/[^/]+$/, fail500);
    await key("r", 300);
    await page.keyboard.type(" One more line.");
    let failed = false;
    for (let i = 0; i < 20 && !failed; i++) { await sleep(250); failed = (await page.locator('[data-save-state="error"]').count()) > 0; }
    must(failed, "no Could not save");
    await page.locator('[data-composer="reply"]').scrollIntoViewIfNeeded();
    await shot("save-failed");
    await page.unroute(/\/drafts\/[^/]+$/, fail500);
    await page.locator('[data-save-state="error"] button').click();
    let ok = false;
    for (let i = 0; i < 20 && !ok; i++) { await sleep(250); ok = (await page.locator('[data-save-state="saved"]').count()) > 0; }
    must(ok, "Retry did not save");
  });

  await check(theme, "Discard leaves at once, Z brings the draft back, and nothing is discarded on the server meanwhile", async () => {
    const n = posts.length;
    await page.locator('[data-composer="reply"]').getByRole("button", { name: "More" }).click(); await sleep(200);
    await page.getByRole("menuitem", { name: "Discard" }).click(); await sleep(400);
    must(await page.locator('[data-composer="reply"]').count() === 0, "the draft is still on screen");
    must(!since(n).some((p) => /\/discard$/.test(p.path)), "the discard was sent at once");
    await key("z", 800);
    must(await page.locator('[data-composer="reply"]').count() === 1, "Z did not bring the draft back");
    await sleep(8600);
    must(!since(n).some((p) => /\/discard$/.test(p.path)), "an undone discard was sent anyway");
  });

  await check(theme, "Cmd Enter sends only from the box, and a stray key never sends", async () => {
    const before = sends().length;
    await page.locator("body").click({ position: { x: 5, y: 5 } }); await sleep(150);
    await key("Meta+Enter", 500);
    await key("Enter", 400);
    must(sends().length === before, "a send went out without the box");
  });

  await check(theme, "Next: the card's Send arms and shows exactly what goes; Esc takes it back; nothing is sent", async () => {
    await go("/next", 1500);
    for (let i = 0; i < 40; i++) { if ((await page.locator("[data-next-card]").getAttribute("data-next-card"))?.endsWith(":t06")) break; await key("j", 150); }
    const box = page.locator('[data-next-draft] [data-composer="reply"]');
    must(await box.count() === 1, "no composer on the Next card");
    await shot("next-idle");
    await shot("next-idle", 390);
    const before = sends().length;
    await box.locator("[data-composer-primary]").click(); await sleep(60);
    await key("Enter", 50); // inside the 400 ms guard: ignored
    await sleep(500);
    must(sends().length === before, "Enter right after arming sent");
    must(await box.getAttribute("data-armed") !== null, "the card's Send did not arm");
    await sleep(1100); // the early Enter shows "Read it first" on the button for a moment
    must(/^Send to /.test(await box.locator("[data-composer-primary]").innerText()), "the armed button does not ask");
    must(await box.locator('[data-recipients="to"] input').count() === 0, "recipients are editable while armed");
    await shot("next-armed");
    await shot("next-armed", 390);
    await key("Escape", 300);
    must(await box.getAttribute("data-armed") === null, "Esc did not take it back");
    await key("2", 500);
    must(await box.getAttribute("data-armed") !== null, "the number did not arm");
    await key("Escape", 300);
    must(sends().length === before, "something was sent");
  });

  await check(theme, "Next: a quick second click or Cmd Enter after arming is held and the button says so", async () => {
    const box = page.locator('[data-next-draft] [data-composer="reply"]');
    const before = sends().length;
    await box.locator("[data-composer-primary]").dblclick(); await sleep(100);
    must(await box.getAttribute("data-armed") !== null, "a double click did not leave it armed");
    must(sends().length === before, "a double click sent");
    await box.locator("[data-composer-primary]").click(); await sleep(80);
    must(/Read it first|^Send to /.test(await box.locator("[data-composer-primary]").innerText()), "the held click left no word on the button");
    await key("Escape", 300);
    await key("Meta+Enter", 40); await key("Meta+Enter", 600);
    must(sends().length === before, "two quick Cmd Enter sent");
    must(await box.getAttribute("data-armed") !== null, "Cmd Enter did not arm");
    must(await box.locator('[data-recipients="to"]').count() === 0 && /Ready to send to /.test(await box.locator("[data-next-ready]").innerText()), "armed does not name the recipients in one band");
    await key("Escape", 300);
  });

  await check(theme, "390: one row docked at the bottom, a quick double tap does not send", async () => {
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: theme, hasTouch: true, isMobile: true, timezoneId: "Asia/Qatar" });
    await phone.addInitScript((t) => { try { localStorage.setItem("remail.theme", t); } catch {} }, theme);
    const p = await phone.newPage();
    const sent = [];
    p.on("request", (r) => { if (/\/drafts\/[^/]+\/send$/.test(new URL(r.url()).pathname)) sent.push(r.url()); });
    await phone.request.post(`${BASE}/api/v1/mailboxes/sample`, { headers: { origin: BASE } });
    await p.goto(`${BASE}/next`); await p.locator("[data-next-card]").waitFor({ timeout: 120000 }); await sleep(2000);
    must(await p.locator("[data-composer-actions]").count() === 1, `${await p.locator("[data-composer-actions]").count()} action rows`);
    must(await p.locator('[data-next-phone-actions] [data-composer-actions="docked"]').count() === 1, "the composer's row is not the docked row");
    const here = await p.locator("[data-next-card]").getAttribute("data-next-card");
    await p.locator("[data-next-phone-send]").tap(); await sleep(60);
    await p.locator('[data-next-send="armed"]').tap(); await sleep(1200);
    must(sent.length === 0 && await p.locator("[data-next-card]").getAttribute("data-next-card") === here, "a double tap sent");
    must(await p.locator('[data-next-send="armed"]').count() === 1, "the double tap took the send back");
    await phone.close();
  });

  await check(theme, "Compose: a chip recipient, a Cc that appears when asked, Cmd Enter sends To, Cc, subject and body", async () => {
    await go("/inbox/vip", 1000);
    await key("w", 600);
    const d = page.locator('[role="dialog"][aria-label="New message"]');
    must(await d.locator('[data-recipients="cc"]').count() === 0, "Cc shows before it is used");
    await shot("compose-empty");
    await page.keyboard.type("lena@initech.example"); await key(",", 250);
    await d.locator("[data-show-cc]").click(); await sleep(200);
    must(await d.locator('[data-recipients="bcc"]').count() === 0, "Bcc opened with Cc");
    await d.locator('[data-recipients="cc"] input').click();
    await page.keyboard.type("sam@acme.com"); await key(",", 250);
    await d.locator('input[aria-label="Subject"]').fill("Checking in");
    await d.locator('textarea[aria-label="Message"]').fill("Hi Lena,\n\nA short note from the composer smoke.\n\nDana");
    await shot("compose-filled");
    await shot("compose-filled", 390);
    const n = posts.length;
    await d.locator('textarea[aria-label="Message"]').focus();
    await key("Meta+Enter", 1400);
    const call = since(n).find((p) => /\/compose\/send$/.test(p.path));
    must(call && JSON.stringify(call.body.to) === '["lena@initech.example"]' && JSON.stringify(call.body.cc) === '["sam@acme.com"]' && call.body.subject === "Checking in", `the send was ${JSON.stringify(call?.body)}`);
    must(!(await d.isVisible()), "Compose stayed open after sending");
  });

  await check(theme, "Compose: Discard empties it at once and Z brings every field back", async () => {
    await key("w", 600);
    const d = page.locator('[role="dialog"][aria-label="New message"]');
    await page.keyboard.type("lena@initech.example"); await key(",", 250);
    await d.locator('input[aria-label="Subject"]').fill("Kept by Undo");
    await d.locator('textarea[aria-label="Message"]').fill("These words come back.");
    await d.locator("[data-compose-discard]").click(); await sleep(400);
    must(!(await d.isVisible()), "Discard did not close Compose");
    await key("z", 400);
    await key("w", 600);
    must(await d.locator('input[aria-label="Subject"]').inputValue() === "Kept by Undo" && await d.locator('textarea[aria-label="Message"]').inputValue() === "These words come back.", "Undo did not bring the message back");
    must(/lena@initech\.example/.test(await d.innerText()), "Undo lost the recipient");
    await d.locator("[data-compose-discard]").click(); await sleep(300);
  });

  await check(theme, "keys with Ask and the reply together: ⌘J types into Ask, R writes, Esc goes back keeping the words, W and Esc open and close Compose", async () => {
    await go(`/thread/${T("t03")}`, 1800);
    const inAsk = () => page.evaluate(() => document.activeElement?.getAttribute("placeholder") ?? "");
    await key("Meta+j", 500);
    must(/^Ask/.test(await inAsk()), `⌘J left focus on ${await inAsk()}`);
    await page.keyboard.type("r");
    must(await page.locator('textarea[placeholder^="Ask"]').inputValue() === "r", "a letter typed in Ask did not stay there");
    await page.locator('textarea[placeholder^="Ask"]').fill("");
    await page.locator('textarea[placeholder^="Ask"]').blur(); await sleep(150);
    await key("r", 400);
    must(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")) === "Draft reply", "R did not put the caret in the reply");
    await page.keyboard.type(" Kept on Esc.");
    await sleep(1200);
    // The sheet: Esc is "Back to the list", from the reply too; the words are saved, not lost.
    await key("Escape", 800);
    must(!page.url().includes("/thread/"), "Esc in the reply did not go back to the list");
    await key("w", 600);
    const d = page.locator('[role="dialog"][aria-label="New message"]');
    must(await d.isVisible(), "W did not open Compose");
    await key("Escape", 400);
    must(!(await d.isVisible()), "Esc did not close Compose");
    await go(`/thread/${T("t03")}`, 1800);
    must((await reply().inputValue()).includes("Kept on Esc."), "the words typed before Esc were lost");
    await key("Meta+j", 300);
  });

  await ctx.close();
}

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log(`  ${f}`); process.exit(1); }

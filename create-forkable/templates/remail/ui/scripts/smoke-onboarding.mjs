// Smoke test for the first run (docs/ONBOARDING.md), keys only, in both themes. Each theme is a fresh
// visitor on the Acme sample:
//   sign in screen -> the sample with Enter -> Next on a chosen first card -> the send tip, the slow second key,
//   the send (the sample answers it from a recording, nothing leaves) -> Done on two cards -> the hand-off tip ->
//   Shift H, a suggested job, Enter -> G W and its first-visit line -> G N -> ? -> G B -> the checklist count ->
//   hiding and bringing back tips -> Settings, Show it again.
// Then the setup screen, rehearsed: the test answers /me and the goals and VIPs lists as a fresh live account
// (a real live account needs a real One sign-in), while the proposals come from the real server and the save is
// checked as sent. Keys only there too: the 600 ms Enter guard, J, Space, X, A, Enter, and Esc to skip.
//
//   node scripts/smoke-onboarding.mjs            light and dark
//   node scripts/smoke-onboarding.mjs dark       one theme
// Env: REMAIL_URL (default http://localhost:5186), PLAYWRIGHT_DIR.
import fs from "node:fs";
import { createRequire } from "node:module";

const BASE = process.env.REMAIL_URL ?? "http://localhost:5186";
const PW = process.env.PLAYWRIGHT_DIR ?? "/tmp/tc-shots/node_modules/playwright-core";
const require = createRequire(`${PW}/`);
const { chromium } = fs.existsSync(`${PW}/package.json`) ? require(PW) : require(`${PW}/playwright-core`);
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
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: theme, timezoneId: "Asia/Qatar" });
  await ctx.addInitScript((t) => { try { localStorage.setItem("remail.theme", t); localStorage.setItem("remail.chat.open", "0"); } catch {} }, theme);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const me = async () => (await ctx.request.get(`${BASE}/api/v1/me`)).json();
  const learned = async () => (await me()).onboarding?.learned ?? [];
  const tip = async () => (await page.locator("[data-tip]").first().getAttribute("data-tip").catch(() => null));
  const path = () => new URL(page.url()).pathname;
  const key = async (k, wait = 250) => { await page.keyboard.press(k); await sleep(wait); };

  await check(theme, "a first visit lands on sign in, with no numbered steps", async () => {
    await page.goto(`${BASE}/`); await sleep(1200);
    must(path() === "/start", `at ${path()}`);
    must(await page.getByRole("button", { name: /Try the Acme sample/ }).isVisible(), "no sample button");
    must(!(await page.getByText("Set your goals and VIPs").count()), "the old steps are still there");
  });

  await check(theme, "the sample opens with the keyboard and lands on Next", async () => {
    for (let i = 0; i < 12; i++) {
      await key("Tab", 80);
      if (await page.evaluate(() => /Try the Acme sample/.test(document.activeElement?.textContent ?? ""))) break;
    }
    await key("Enter", 0);
    await page.waitForURL(/\/next$/, { timeout: 120000 });
    await page.locator("[data-next-card]").waitFor();
    await sleep(800);
  });

  await check(theme, "the first card is a plain card whose pick is a send, with the send tip", async () => {
    must(!(await page.locator("[data-next-handoff]").count()), "the first card came back from a hand-off");
    must(await page.locator('[data-pick][data-option^="send"]').count() === 1, "the pick is not a send");
    must(await tip() === "pickSend", `tip ${await tip()}`);
    must(await page.locator("[data-tip]").count() === 1, "more than one tip");
    const label = await page.locator("[data-tip]").getAttribute("aria-label");
    must(/Enter gets it ready, Enter again sends/.test(label ?? ""), `spoken: ${label}`);
  });

  await check(theme, "Enter arms the send and the tip says the second key sends", async () => {
    await key("Enter", 300);
    must(await page.locator('[data-next-send="armed"]').count() === 1, "not armed");
    must(await tip() === "armed", `tip ${await tip()}`);
  });

  await check(theme, "a quick second Enter does not send while the tip shows", async () => {
    await key("Enter", 200);
    must(await page.locator('[data-next-send="armed"]').count() === 1, "it sent on a quick second key");
    must(await page.locator("[data-tip-early]").count() === 1, "the ignored key said nothing");
    must(!(await learned()).includes("twoKey"), "marked as sent");
  });

  await check(theme, "Esc takes it back, then the two keys send it", async () => {
    await key("Escape", 300);
    must(!(await page.locator('[data-next-send="armed"]').count()), "still armed after Esc");
    const subject = await page.locator("[data-next-card] h2").textContent();
    await key("Enter", 1000);
    await key("Enter", 2500);
    const now = await page.locator("[data-next-card] h2").textContent().catch(() => "");
    must(now !== subject, "still on the same card");
    const l = await learned();
    must(l.includes("pick") && l.includes("twoKey"), `learned ${l.join(",")}`);
    must(!l.includes("liveSend"), "a sample send counted as a real one");
  });

  await check(theme, "the checklist shows real progress", async () => {
    const t = await page.locator("[data-getting-started] [data-checklist-count]").textContent();
    must(/^1 of 5$/.test(t?.trim() ?? ""), `count ${t}`); // only Answer a card: the sample's own goals give no free progress
    const bar = page.locator('[data-getting-started] [role="progressbar"]');
    must(await bar.getAttribute("aria-valuenow") === "1", "progressbar value");
  });

  await check(theme, "after two more answers, the hand-off tip shows on a card that can be handed off", async () => {
    for (let n = 0, i = 0; n < 2 && i < 10; i++) {
      if (await page.locator('[data-option="done"]').count()) { await key("e", 1400); n++; } else await key("j", 500);
    }
    for (let i = 0; i < 10 && (await tip()) !== "handoff"; i++) await key("j", 500);
    must(await tip() === "handoff", `tip ${await tip()}`);
    must(await page.locator('[data-option="handoff"]').count() >= 1, "no hand-off option on the card");
  });

  await check(theme, "Shift H, a suggested job and Enter hand it off; the toast says where it went", async () => {
    await key("Shift+H", 900);
    must(await page.locator("[data-handoff-dialog]").count() === 1, "no dialog");
    await key("1", 200);
    await page.locator("[data-handoff-goal]").focus();
    await key("Enter", 2500);
    must(!(await page.locator("[data-handoff-dialog]").count()), "dialog still open");
    must(await page.getByText("With Remail now").count() >= 1, "no toast");
    must((await learned()).includes("handoff"), "hand-off not learned");
    must(await tip() !== "handoff", "the hand-off tip is still on screen");
  });

  await check(theme, "G W opens With Remail with its first-visit line, learned on leaving", async () => {
    await key("g", 60); await key("w", 1200);
    must(path() === "/with-remail", `at ${path()}`);
    must(await page.locator('[data-tip="withRemail"]').count() === 1, "no first-visit line");
    await key("g", 60); await key("n", 1500);
    must(path() === "/next", `at ${path()}`);
    must((await learned()).includes("withRemail"), "not learned");
  });

  await check(theme, "? opens every key, G B opens the brief and ticks it off", async () => {
    await key("?", 400);
    must(await page.getByRole("dialog", { name: "Keyboard" }).count() === 1, "no sheet");
    await key("Escape", 300);
    await key("g", 60); await key("b", 1800);
    must(path() === "/brief", `at ${path()}`);
    const o = (await me()).onboarding;
    must(o.checklist.items.find((i) => i.key === "brief").done, "brief not done");
    must(o.checklist.done === 3, `done ${o.checklist.done}`);
  });

  await check(theme, "the checklist opens as a list with keys and real done marks", async () => {
    await page.locator("[data-getting-started] button").first().click();
    await sleep(300);
    must(await page.locator('[data-checklist-item][data-done]').count() === 3, "three done items");
    must(await page.locator('[data-checklist-item="ask"]:not([data-done])').count() === 1, "Ask is not open");
    await key("Escape", 200);
  });

  await check(theme, "tips turned off are back on with the Settings switch", async () => {
    await mark(ctx, { learned: "pick" }); // already learned: no change
    await ctx.request.post(`${BASE}/api/v1/onboarding`, { data: { tipsOff: true }, headers: { origin: BASE } });
    await page.goto(`${BASE}/settings/general`); await sleep(1200);
    const sw = page.locator('[data-settings-getting-started] [role="switch"]').first();
    must(await sw.getAttribute("aria-checked") === "false", "switch not off");
    await sw.focus(); await key("Space", 800);
    must((await me()).onboarding.tipsOff === false, "tips still off");
  });

  await check(theme, "Show it again starts the tips over and opens Next on the sample", async () => {
    await page.locator("[data-onboarding-reset]").focus();
    await key("Enter", 2500);
    must(path() === "/next", `at ${path()}`);
    must((await learned()).length === 0, "learned not cleared");
    must(["pick", "pickSend"].includes(await tip()), `tip ${await tip()}`);
  });

  await check(theme, "Hide tips takes the tip away, and Undo brings it back", async () => {
    await page.locator("[data-tips-hide]").focus();
    await key("Enter", 900);
    must(!(await page.locator("[data-tip]").count()), "tip still there");
    must((await me()).onboarding.tipsOff === true, "not stored");
    await page.getByRole("button", { name: "Undo" }).last().click();
    await sleep(900);
    must((await me()).onboarding.tipsOff === false, "Undo did not bring them back");
    must(await page.locator("[data-tip]").count() === 1, "no tip after Undo");
  });

  await check(theme, "Ask on Next is about the card on screen, ready to type, with no model picker", async () => {
    await page.goto(`${BASE}/next`); await sleep(1800);
    const subject = (await page.locator("[data-next-card] h2").first().textContent())?.trim() ?? "";
    await key("Meta+j", 700);
    must(await page.evaluate(() => document.activeElement?.tagName === "TEXTAREA"), "Ask did not open ready to type");
    const line = await page.getByText(/^Looking at/).first().textContent();
    must(line?.includes(subject) && !/VIPs/.test(line), `context line: ${line}`);
    must(await page.locator("[data-ask-engine-link]").count() === 1, "no quiet Settings link");
    must(!(await page.locator('[role="menuitemradio"]').count()), "a model menu is open");
    const here = await page.locator("[data-next-card]").getAttribute("data-next-card");
    await page.keyboard.type("hello e j 1", { delay: 20 }); await sleep(300);
    must(await page.locator("[data-next-card]").getAttribute("data-next-card") === here, "typing in Ask moved the card");
    await key("Meta+j", 400);
  });

  await check(theme, "Ask off a lane is about the whole inbox, not the last lane visited", async () => {
    await page.goto(`${BASE}/brief`); await sleep(1500);
    await key("Meta+j", 700);
    const line = await page.getByText(/^Looking at/).first().textContent();
    must(line === "Looking at your whole inbox", `context line: ${line}`);
    await key("Meta+j", 300);
  });

  // ---- Setup, rehearsed as a fresh live account ----------------------------------------------
  let live = true, posted = null;
  await page.route("**/api/v1/me", async (route) => {
    const res = await route.fetch(); const body = await res.json();
    if (live) body.mailboxes = body.mailboxes.map((m) => ({ ...m, source: "live", mode: "connect", onboarded: false, label: "dana@acme.com" }));
    await route.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/v1\/mailboxes\/[^/]+\/(goals|vips)$/, (route) => (live && route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.fallback()));
  await page.route(/\/onboarding\/setup$/, async (route) => { posted = JSON.parse(route.request().postData()); live = false; await route.fulfill({ json: { vips: posted.vips.length, goals: posted.goals.length } }); });

  await check(theme, "a live account that was never set up opens on setup, from anywhere", async () => {
    await page.goto(`${BASE}/inbox/vip`); await sleep(2500);
    must(path() === "/start", `at ${path()}`);
    must(await page.getByRole("heading", { name: "Here's who and what matters to you" }).count() === 1, "no setup heading");
    must(await page.locator("[data-sort-line]").count() === 1, "no sort line");
  });

  await check(theme, "Enter right away does nothing (the guard after sign-in)", async () => {
    await page.goto(`${BASE}/start`);
    await page.locator('[data-row^="vip:"]').first().waitFor();
    await key("Enter", 400);
    must(path() === "/start" && posted === null, "Enter confirmed too soon");
  });

  await check(theme, "only VIPs written to at least twice start ticked (three at most), no goal is, focus on the first row", async () => {
    await sleep(500);
    const mbId = (await me()).mailboxes[0].id;
    const sug = await (await ctx.request.get(`${BASE}/api/v1/mailboxes/${mbId}/onboarding/suggestions`)).json();
    const want = Math.min(3, sug.vips.filter((v) => v.sentCount >= 2).length);
    const ticked = await page.locator('[data-row^="vip:"]:checked').count();
    must(ticked === want, `ticked ${ticked}, want ${want}`);
    must(await page.locator('[data-row^="goal:"]:checked').count() === 0, "a goal starts ticked");
    must(await page.evaluate(() => document.activeElement?.getAttribute("data-row")?.startsWith("vip:")), "focus not on the first row");
    must(await page.locator('fieldset[data-setup="vips"] legend').count() === 1, "no fieldset legend");
  });

  await check(theme, "J, Space, X and A pick with the keyboard; ticked goals show their order", async () => {
    const before = await page.locator('[data-row^="vip:"]:checked').count();
    await key("j", 80); await key("Space", 120); // toggle the second VIP
    const vipsNow = await page.locator('[data-row^="vip:"]:checked').count();
    must(Math.abs(vipsNow - before) === 1, "Space did not toggle");
    for (let i = 0; i < 12; i++) { if ((await page.evaluate(() => document.activeElement?.getAttribute("data-row") ?? "")).startsWith("goal:")) break; await key("j", 60); }
    const first = await page.evaluate(() => document.activeElement?.getAttribute("data-row"));
    await key("x", 120);
    await key("a", 250);
    await page.keyboard.type("Renew the three biggest contracts");
    await key("Enter", 400);
    must(await page.locator('[data-row^="goal:"]:checked').count() === 2, "two goals ticked");
    const summary = await page.locator("[data-setup-summary]").textContent();
    must(/, 2 goals$/.test(summary ?? ""), summary);
    must(first?.startsWith("goal:"), "never reached a goal");
  });

  await check(theme, "Enter starts: VIPs and goals in the order ticked, the browser's time zone, then Next", async () => {
    await page.locator('[data-row^="vip:"]').first().focus();
    const vipsChecked = await page.locator('[data-row^="vip:"]:checked').count();
    await key("Enter", 2500);
    must(posted && posted.goals.length === 2 && posted.vips.length === vipsChecked, JSON.stringify(posted));
    must(posted.goals[1].title === "Renew the three biggest contracts", "order");
    must(posted.timezone === "Asia/Qatar", posted.timezone);
    must(path() === "/next", `at ${path()}`);
  });

  await check(theme, "Esc skips setup and saves nothing", async () => {
    live = true; posted = null;
    await page.goto(`${BASE}/start`); await page.locator('[data-row^="vip:"]').first().waitFor(); await sleep(700);
    await key("Escape", 2000);
    must(posted && posted.vips.length === 0 && posted.goals.length === 0, JSON.stringify(posted));
    must(path() === "/next", `at ${path()}`);
  });
  await page.unrouteAll({ behavior: "ignoreErrors" });

  await check(theme, "no page errors", async () => { must(errors.length === 0, errors.join(" | ")); });
  await ctx.close();
}
// ---- A phone: the send action stays on screen, and it still takes two taps -------------------
for (const theme of themes) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: theme, hasTouch: true, isMobile: true, timezoneId: "Asia/Qatar" });
  await ctx.addInitScript((t) => { try { localStorage.setItem("remail.theme", t); } catch {} }, theme);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await ctx.request.post(`${BASE}/api/v1/mailboxes/sample`, { headers: { origin: BASE } });
  await page.goto(`${BASE}/next`); await sleep(2500);
  await check(theme, "390: the send row is on screen without scrolling, under a long draft", async () => {
    const bar = page.locator("[data-next-phone-actions]");
    must(await bar.count() === 1, "no phone send row");
    const box = await bar.boundingBox();
    must(box && box.y + box.height <= 844 && box.y > 400, `row at ${JSON.stringify(box)}`);
    must(await page.locator('[data-next-send="armed"]').count() === 0, "armed before any tap");
  });
  await check(theme, "390: one tap gets it ready without moving the options, a second sends; the tip says Tap", async () => {
    const tipText = await page.locator("[data-tip]").first().textContent();
    must(/tap/i.test(tipText ?? "") && !/↵/.test(tipText ?? ""), `tip: ${tipText}`);
    const here = await page.locator("[data-next-card]").getAttribute("data-next-card");
    const optionsAt = async () => (await page.locator("[data-next-options]").boundingBox())?.y ?? -1;
    const before = await optionsAt();
    await page.locator("[data-next-phone-send]").tap(); await sleep(1000);
    must(await page.locator('[data-next-send="armed"]').count() === 1, "first tap did not arm");
    must(Math.abs((await optionsAt()) - before) < 1, `the options moved when the send armed (${before} to ${await optionsAt()}), so a double tap could land on another option`);
    must(await page.locator("[data-next-card]").getAttribute("data-next-card") === here, "first tap sent");
    await page.locator('[data-next-send="armed"]').tap(); await sleep(2500);
    must(await page.locator("[data-next-card]").getAttribute("data-next-card") !== here, "second tap did not send");
  });
  await ctx.close();
}

await browser.close();

async function mark(ctx, body) { await ctx.request.post(`${BASE}/api/v1/onboarding`, { data: body, headers: { origin: BASE } }); }

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log(failures.join("\n")); process.exit(1); }

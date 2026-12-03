// "Your order wins" in a real browser, on the Acme sample: loud mail from strangers sits under your goals
// and VIPs, the honest urgent thread (a meeting tomorrow) leads the Goals lane, the why line names your own
// signal and never the sender's words, and Settings, Goals reorders by drag and by keyboard, which re-sorts
// the Goals lane. Light and dark, at 1024, 1280 and 1536; screenshots in docs/qa/order/.
//
// Run against your own copy: REMAIL_URL=http://localhost:5185 PLAYWRIGHT_DIR=<folder with playwright-core>
//   node ui/scripts/smoke-order.mjs [light,dark]
// It opens the sample itself when the browser has no session. It puts the goal order back when it is done.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const BASE = process.env.REMAIL_URL ?? "http://localhost:5185";
const PW = process.env.PLAYWRIGHT_DIR ?? "/tmp/tc-shots/node_modules/playwright-core";
const require = createRequire(`${PW}/`);
const { chromium } = fs.existsSync(`${PW}/package.json`) ? require(PW) : require(`${PW}/playwright-core`);
const themes = (process.argv[2] ?? "light,dark").split(",");
const SHOTS = process.env.SHOTS ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docs/qa/order");
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const failures = [];
async function check(theme, name, fn) {
  try { await fn(); pass++; console.log(`ok    [${theme}] ${name}`); }
  catch (e) { fail++; failures.push(`[${theme}] ${name}: ${String(e.message ?? e).split("\n")[0]}`); console.log(`FAIL  [${theme}] ${name}: ${String(e.message ?? e).split("\n")[0]}`); }
}
const must = (cond, msg) => { if (!cond) throw new Error(msg); };
const SENDER_WORDS = /urgent|asap|final notice|reply today|action required|top goal|at the top|expires today|last chance/i;

const browser = await chromium.launch({ channel: "chrome", headless: true });
let state;

for (const theme of themes) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: theme, timezoneId: "Asia/Qatar", storageState: state });
  await ctx.addInitScript((t) => { try { localStorage.setItem("remail.theme", t); localStorage.setItem("remail.chat.open", "0"); } catch {} }, theme);
  const page = await ctx.newPage();
  const api = async (p, method = "GET", body) => {
    const res = await ctx.request.fetch(`${BASE}/api/v1${p}`, { method, data: body, headers: body ? { "content-type": "application/json" } : undefined });
    return res.status() === 204 ? null : res.json();
  };
  const go = async (p, wait = 900) => { await page.goto(BASE + p); await page.waitForLoadState("domcontentloaded"); await sleep(wait); };
  const size = async (w, h = 860) => { await page.setViewportSize({ width: w, height: h }); await sleep(300); };
  const shot = async (name) => page.screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`) });

  let me = await api("/me");
  if (!me.mailboxes?.length) {
    await go("/start", 1500);
    await page.getByRole("button", { name: /sample/i }).first().click();
    for (let i = 0; i < 120; i++) { me = await api("/me"); if (me.mailboxes?.length) break; await sleep(1000); }
  // These checks are about Next and the inbox with first-run tips off; smoke-onboarding.mjs covers tips on (docs/ONBOARDING.md).
  await page.request.post(`${BASE}/api/v1/onboarding`, { data: { tipsOff: true }, headers: { origin: BASE } });
  }
  state = await ctx.storageState();
  const MB = me.mailboxes[0].id;
  const id = (t) => `${MB}:${t}`;
  const lane = async (l) => (await api(`/mailboxes/${MB}/inbox?lane=${l}`)).rows;
  // The sample judges in the background on first open: wait for the three new threads to be sorted.
  for (let i = 0; i < 90; i++) {
    const s = await lane("screener"), g = await lane("goals");
    if (s.some((r) => r.threadId === id("t48")) && s.some((r) => r.threadId === id("t49")) && g.some((r) => r.threadId === id("t50"))) break;
    await sleep(1000);
  }
  const goalsBefore = await api(`/mailboxes/${MB}/goals`);

  await check(theme, "the loud mails from strangers sit in New senders, under every goal and VIP thread", async () => {
    const [s, g, v] = [await lane("screener"), await lane("goals"), await lane("vip")];
    const loud = s.filter((r) => [id("t48"), id("t49")].includes(r.threadId));
    must(loud.length === 2, `found ${loud.length} of the 2 loud mails in New senders`);
    const top = Math.max(...loud.map((r) => r.priority));
    const floor = Math.min(...g.concat(v).map((r) => r.priority));
    must(top < floor, `loud mail at ${top}, lowest goal or VIP thread at ${floor}`);
    must(loud.every((r) => !r.hasDraft && !r.goal && !r.vip), "a loud mail got a draft, a goal or a VIP");
  });

  await check(theme, "the honest urgent thread (a meeting tomorrow) rises to the top of the Goals lane", async () => {
    const g = await lane("goals");
    const place = g.filter((r) => !r.pinned).findIndex((r) => r.threadId === id("t50"));
    must(place >= 0 && place < 3, `the meeting thread is number ${place + 1} in Goals`);
    const brief = (await lane("screener")).concat(g, await lane("vip"), await lane("reply")).sort((a, b) => b.priority - a.priority);
    const at = (t) => brief.findIndex((r) => r.threadId === id(t));
    must(at("t50") < at("t48") && at("t50") < at("t49"), "the meeting thread does not outrank the loud mail");
  });

  for (const w of [1024, 1280, 1536]) {
    await check(theme, `New senders at ${w}: the loud mails show with nothing pushed up`, async () => {
      await size(w);
      await go("/inbox/screener", 1200);
      const order = await page.locator("[data-thread]").evaluateAll((els) => els.map((e) => e.getAttribute("data-thread")));
      const loudAt = order.map((t, i) => ([id("t48"), id("t49")].includes(t) ? i : -1)).filter((i) => i >= 0);
      must(loudAt.length === 2, `loud rows on screen: ${loudAt.length}`);
      const rows = await lane("screener");
      must(rows.filter((r) => [id("t48"), id("t49")].includes(r.threadId)).every((r) => r.priority === 0 && !r.hasDraft), "a loud mail was pushed up or got a draft");
      await shot(`screener-${w}`);
    });
    await check(theme, `Goals at ${w}: the meeting thread is near the top`, async () => {
      await size(w);
      await go("/inbox/goals", 1200);
      const top = await page.locator("[data-thread]").evaluateAll((els) => els.slice(0, 3).map((e) => e.getAttribute("data-thread")));
      must(top.includes(id("t50")), `top rows are ${top.join(", ")}`);
      await shot(`goals-${w}`);
    });
  }
  await size(1280);

  await check(theme, "why line on the meeting thread names your goal and your meeting", async () => {
    await go(`/thread/${id("t50")}`, 1400);
    const s = (await page.locator('[data-why="sentence"]').innerText()).trim();
    must(/Your goal: Close the seed round\./.test(s) && /You meet Grace in the next two days\./.test(s), `why says "${s}"`);
    await page.locator('[data-why="sentence"]').click().catch(() => {});
    await sleep(400);
    await shot("why-meeting");
  });

  await check(theme, "why line on a loud mail never repeats the sender's words", async () => {
    for (const t of ["t48", "t49"]) {
      await go(`/thread/${id(t)}`, 1400);
      const s = (await page.locator('[data-why="sentence"]').innerText()).trim();
      must(!SENDER_WORDS.test(s), `${t} why says "${s}"`);
      must(/Its own urgency does not move it up\./.test(s), `${t} why does not say its urgency was set aside: "${s}"`);
    }
    await shot("why-loud");
  });

  await check(theme, "Settings, Goals: keyboard moves a goal and the Goals lane follows", async () => {
    await go("/settings/goals", 1200);
    const rows = () => page.locator("[data-goal-row]").evaluateAll((els) => els.map((e) => e.getAttribute("data-goal-row")));
    const before = await rows();
    must(before.length >= 3, `only ${before.length} goals`);
    await shot("settings-goals");
    // Move the last goal to the top with Home.
    const last = before[before.length - 1];
    await page.locator(`[data-goal-row="${last}"] [data-goal-handle]`).focus();
    await page.keyboard.press("Home");
    await sleep(900);
    const after = await rows();
    must(after[0] === last, `first is ${after[0]}, wanted ${last}`);
    const live = (await page.locator("[data-order-said]").innerText()).trim();
    must(/is now number 1 of/.test(live), `screen reader line: "${live}"`);
    must(await page.locator(`[data-goal-row="${last}"] [data-goal-handle]`).evaluate((e) => e === document.activeElement), "focus left the moved handle");
    const saved = (await api(`/mailboxes/${MB}/goals`)).map((g) => g.id);
    must(saved[0] === last, "the server did not save the new order");
    const g = await lane("goals");
    const firstWithGoal = g.find((r) => !r.pinned && r.goal);
    const hasLast = g.some((r) => r.goal?.id === last);
    must(!hasLast || firstWithGoal?.goal?.id === last, `Goals lane starts with ${firstWithGoal?.goal?.title}, not the goal moved to the top`);
    await shot("settings-goals-moved");
    // The toast's Undo puts it back.
    await sleep(400);
    await page.getByRole("button", { name: "Undo" }).last().click();
    await sleep(900);
    const undone = (await api(`/mailboxes/${MB}/goals`)).map((g) => g.id);
    must(undone.join() === before.join(), `undo left ${undone.join()} (was ${before.join()})`);
  });

  await check(theme, "Settings, Goals: drag a goal down by its handle", async () => {
    await go("/settings/goals", 1200);
    const rows = () => page.locator("[data-goal-row]").evaluateAll((els) => els.map((e) => e.getAttribute("data-goal-row")));
    const before = await rows();
    await page.locator(`[data-goal-row="${before[0]}"] [data-goal-handle]`).dragTo(page.locator(`[data-goal-row="${before[1]}"]`));
    await sleep(900);
    const after = await rows();
    must(after[0] === before[1] && after[1] === before[0], `order after drag ${after.join()}`);
    const saved = (await api(`/mailboxes/${MB}/goals`)).map((g) => g.id);
    must(saved.join() === after.join(), "the server did not save the dragged order");
  });

  // Put the order back the way it was.
  await api(`/mailboxes/${MB}/goals/order`, "PUT", { ids: goalsBefore.map((g) => g.id) });
  await ctx.close();
}

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { for (const f of failures) console.log(`  ${f}`); process.exit(1); }

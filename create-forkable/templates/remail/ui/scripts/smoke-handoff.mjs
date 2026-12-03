// Browser smoke for Hand off (docs/HANDOFF.md) on a fresh Acme sample: the seeded hand-offs (one working, one
// ready to send, one stuck), the row chip and line, the reader card, With Remail (G W, the sidebar count, Take it
// back and Undo), the dialog (Shift H, a suggestion by number, Enter), the Cheatsheet, and that no key in any of
// it sends mail. Light and dark, at 1024, 1280 and 1536, with screenshots in docs/qa/handoff/.
//
//   node scripts/smoke-handoff.mjs                 light and dark
//   node scripts/smoke-handoff.mjs dark            one theme
//
// Env: REMAIL_URL (default http://localhost:5184), PLAYWRIGHT_DIR (playwright-core's folder), SHOTS (default
// ../docs/qa/handoff). Each theme opens its own fresh sample (a new browser context is a new visitor).
// What it changes: the hand-off it starts is taken back with Undo. A reply's Send is intercepted, so nothing is
// sent even on the sample. Starting a hand-off runs its first turn in the background; on a machine with a local
// coding agent that turn may call it (the sample has no recording for that thread); Undo drops its answer.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const BASE = process.env.REMAIL_URL ?? "http://localhost:5184";
const PW = process.env.PLAYWRIGHT_DIR ?? "/tmp/tc-shots/node_modules/playwright-core";
const SHOTS = process.env.SHOTS ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docs/qa/handoff");
const require = createRequire(`${PW}/`);
const { chromium } = fs.existsSync(`${PW}/package.json`) ? require(PW) : require(`${PW}/playwright-core`);
const themes = (process.argv[2] ?? "light,dark").split(",");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(SHOTS, { recursive: true });

let pass = 0, fail = 0;
const failures = [];
async function check(theme, name, fn) {
  try { await fn(); pass++; console.log(`ok    [${theme}] ${name}`); }
  catch (e) { fail++; failures.push(`[${theme}] ${name}: ${String(e.message ?? e).split("\n")[0]}`); console.log(`FAIL  [${theme}] ${name}: ${String(e.message ?? e).split("\n")[0]}`); }
}
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch({ channel: "chrome", headless: true });
for (const theme of themes) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: theme, timezoneId: "America/Los_Angeles" });
  await ctx.addInitScript((t) => { try { localStorage.setItem("remail.theme", t); localStorage.setItem("remail.chat.open", "0"); } catch {} }, theme);
  const page = await ctx.newPage();
  const api = async (p) => (await ctx.request.get(`${BASE}/api/v1${p}`)).json();
  const go = async (p, wait = 900) => { await page.goto(BASE + p); await page.waitForLoadState("domcontentloaded"); await sleep(wait); };
  const size = async (w, h = 860) => { await page.setViewportSize({ width: w, height: h }); await sleep(300); };
  const shot = async (name) => { await page.screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`) }); };
  let sends = 0;
  await page.route(/\/drafts\/[^/]+\/send$/, (route) => { sends++; return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "smoke", message: "Stopped by the smoke test." } }) }); });

  let me = await api("/me");
  if (!me.mailboxes?.length) {
    await go("/start", 1500);
    await page.getByRole("button", { name: /sample/i }).first().click();
    for (let i = 0; i < 120; i++) { me = await api("/me"); if (me.mailboxes?.length) break; await sleep(1000); }
  // These checks are about Next and the inbox with first-run tips off; smoke-onboarding.mjs covers tips on (docs/ONBOARDING.md).
  await page.request.post(`${BASE}/api/v1/onboarding`, { data: { tipsOff: true }, headers: { origin: BASE } });
  }
  const MB = me.mailboxes[0].id;
  // The mailbox row exists before the sample is synced and its hand-offs are seeded: wait for them.
  let list = await api(`/mailboxes/${MB}/handoffs`);
  for (let i = 0; i < 90 && (list.handoffs?.length ?? 0) < 4; i++) { await sleep(1000); list = await api(`/mailboxes/${MB}/handoffs`); }
  const byState = (s) => list.handoffs.find((h) => h.state === s);

  await check(theme, "the sample has one hand-off working, one ready to send, one stuck and one done", async () => {
    must(list.handoffs.length === 4, `${list.handoffs.length} hand-offs`);
    must(byState("ready") && byState("stuck") && byState("done"), JSON.stringify(list.handoffs.map((h) => h.state)));
    must(list.working + list.back === 4, JSON.stringify({ w: list.working, b: list.back }));
  });

  await check(theme, "rows that came back carry the chip and Remail's line", async () => {
    await size(1280); await go("/inbox/reply", 1200);
    const ready = page.locator(`[data-thread="${byState("ready").threadId}"]`);
    const stuck = page.locator(`[data-thread="${byState("stuck").threadId}"]`);
    must(await ready.count() === 1 && await stuck.count() === 1, "returned threads are not in Needs reply");
    must((await ready.locator("[data-handoff]:visible").innerText()).trim() === "Ready to send", "no Ready to send chip");
    must((await stuck.locator("[data-handoff]:visible").innerText()).trim() === "Needs you", "no Needs you chip");
    must(/Which one should I tell him/.test(await stuck.locator("[data-row-line]:visible").innerText()), "the stuck row does not show the question");
    await shot("inbox-1280");
  });

  await check(theme, "a working hand-off is in no lane, and the sidebar counts it", async () => {
    const working = list.handoffs.filter((h) => h.state === "working");
    for (const h of working) must(await page.locator(`[data-thread="${h.threadId}"]`).count() === 0, `${h.subject} is in a lane`);
    const link = page.getByRole("link", { name: /With Remail/ });
    must(await link.count() >= 1, "no With Remail link");
    if (working.length) must(new RegExp(String(working.length)).test(await link.first().innerText()), "no count beside With Remail");
  });

  await check(theme, "G W opens With Remail with each job, what it waits for and when it looks again", async () => {
    await page.keyboard.press("g"); await page.keyboard.press("w"); await sleep(900);
    must(new URL(page.url()).pathname === "/with-remail", page.url());
    must(await page.locator("[data-handoff]").count() === 4, `${await page.locator("[data-handoff]").count()} rows`);
    const w = page.locator('[data-handoff][data-state="working"] [data-handoff-status]');
    if (await w.count()) must(/Waiting for|working/i.test(await w.first().innerText()), await w.first().innerText());
    await page.locator('[data-handoff]').first().getByRole("button", { name: "What Remail did" }).click();
    must(await page.locator("[data-handoff-log] li").count() >= 2, "the log does not open");
    for (const w of [1024, 1280, 1536]) { await size(w); await shot(`with-remail-${w}`); }
    await size(1280);
  });

  await check(theme, "Take it back puts the thread in its lane, and Undo gives it back", async () => {
    const stuck = byState("stuck");
    await page.locator(`[data-handoff="${stuck.id}"] [data-take-back]`).click();
    await sleep(900);
    must(await page.locator(`[data-handoff="${stuck.id}"]`).count() === 0, "still listed");
    must((await page.locator('[role="status"]').last().innerText()).includes("Taken back"), "no toast");
    await page.keyboard.press("z"); await sleep(1200);
    must(await page.locator(`[data-handoff="${stuck.id}"]`).count() === 1, "Undo did not give it back");
  });

  await check(theme, "the ready thread opens on Remail's card and its draft, and the send key is the person's", async () => {
    const ready = byState("ready");
    await go(`/thread/${encodeURIComponent(ready.threadId)}`, 1500);
    const card = page.locator('[data-handoff-card][data-state="ready"]');
    must(await card.count() === 1, "no ready card");
    must(/Ready to send/.test(await card.innerText()), "card does not say Ready to send");
    const draft = await page.locator('section[aria-label="Draft"] textarea').inputValue();
    must(/I'm free .+ or .+/.test(draft), `the draft does not offer times: ${draft.slice(0, 80)}`);
    // The send key works only from the reply box: Mod+Enter anywhere else, and a bare Enter, send nothing.
    await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
    await page.keyboard.press("Meta+Enter"); await sleep(200);
    await page.keyboard.press("Control+Enter"); await sleep(200);
    await page.keyboard.press("Enter"); await sleep(300);
    must(sends === 0, "a key outside the reply box sent mail");
    for (const w of [1024, 1280, 1536]) { await size(w); await shot(`reader-ready-${w}`); }
    await size(1280);
  });

  await check(theme, "the stuck thread asks its one question with an answer box", async () => {
    await go(`/thread/${encodeURIComponent(byState("stuck").threadId)}`, 1500);
    const card = page.locator('[data-handoff-card][data-state="stuck"]');
    must(await card.count() === 1, "no stuck card");
    must(/Which one should I tell him you want/.test(await card.innerText()), "no question");
    must(await card.locator("[data-handoff-answer]").count() === 1, "no answer box");
    await shot("reader-stuck-1280");
  });

  await check(theme, "the done thread comes back Handed back with what Remail did", async () => {
    const done = byState("done");
    await go(`/thread/${encodeURIComponent(done.threadId)}`, 1500);
    const card = page.locator('[data-handoff-card][data-state="done"]');
    must(await card.count() === 1, "no done card");
    must(/Thursday at 10am/.test(await card.innerText()), "no summary");
    await shot("reader-done-1280");
  });

  await check(theme, "answering the stuck card: Remail writes the reply to Frank from the recorded step", async () => {
    const stuck = byState("stuck");
    await go(`/thread/${encodeURIComponent(stuck.threadId)}`, 1500);
    const card = page.locator('[data-handoff-card][data-state="stuck"]');
    await card.locator("[data-handoff-answer]").fill("24 months");
    await card.getByRole("button", { name: "Answer" }).click();
    let h = null;
    // Wait for the answer to land (it is in the log), then for the turn it starts to finish.
    const answered = (x) => x?.log.some((e) => e.text === 'You answered: "24 months"');
    for (let i = 0; i < 60; i++) { h = (await api(`/mailboxes/${MB}/handoffs`)).handoffs.find((x) => x.id === stuck.id); if (answered(h) && h.state !== "working") break; await sleep(500); }
    must(h?.state === "ready", `state ${h?.state}`);
    const t = await api(`/mailboxes/${MB}/threads/${encodeURIComponent(stuck.threadId)}`);
    must(t.draft?.id === h.draftId && /24 months at \$9,400/.test(t.draft.body) && t.draft.to.join() === "frank@molinariproperties.com", `draft: ${t.draft?.body?.slice(0, 80)}`);
    must(sends === 0, "something was sent");
  });

  await check(theme, "Shift H opens the dialog with suggested jobs; a number picks one; Enter hands it off and the thread leaves the lane", async () => {
    await go("/inbox/vip", 1200);
    const inbox = await api(`/mailboxes/${MB}/inbox?lane=vip`);
    const row = inbox.rows.find((r) => !r.handoff && /Offsite|Term sheet|Board/.test(r.subject)) ?? inbox.rows.find((r) => !r.handoff);
    must(row, "no row to hand off");
    await page.locator(`[data-thread="${row.threadId}"]`).first().click({ position: { x: 5, y: 5 } }).catch(() => undefined);
    await page.keyboard.press("Escape"); await sleep(300);
    await page.locator(`[data-thread="${row.threadId}"]`).first().dispatchEvent("mousedown");
    await sleep(200);
    await page.keyboard.press("Shift+H"); await sleep(1200);
    const dlg = page.locator("[data-handoff-dialog]");
    must(await dlg.count() === 1, "no dialog");
    must(await dlg.locator("[data-suggestion]").count() >= 1, "no suggestions");
    await page.keyboard.press("1"); await sleep(200);
    const goal = await dlg.locator("[data-handoff-goal]").inputValue();
    must(goal.length > 10, "1 did not pick the first suggestion");
    for (const w of [1024, 1536]) { await size(w); await shot(`dialog-${w}`); }
    await size(1280);
    await dlg.locator("[data-handoff-submit]").click();
    await sleep(1500);
    must((await page.locator('[role="status"]').last().innerText()).includes("With Remail now"), "no toast");
    must(await page.locator(`[data-thread="${row.threadId}"]`).count() === 0, "the thread is still in the lane");
    const after = await api(`/mailboxes/${MB}/handoffs`);
    must(after.handoffs.some((h) => h.threadId === row.threadId && h.goal === goal), "not listed in With Remail");
    await page.keyboard.press("z"); await sleep(1500);
    must(await page.locator(`[data-thread="${row.threadId}"]`).count() === 1, "Undo did not bring it back");
  });

  await check(theme, "the Cheatsheet lists Shift H and G W", async () => {
    await page.keyboard.press("?"); await sleep(500);
    const text = await page.locator('[role="dialog"]').last().innerText();
    must(/Hand off to Remail/.test(text) && /With Remail/.test(text), "missing from the Cheatsheet");
    await page.keyboard.press("Escape");
  });

  await check(theme, "no mail was sent by any of it", async () => { must(sends === 0, `${sends} sends`); });
  await ctx.close();
}
await browser.close();
console.log(`\n${pass}/${pass + fail} passed`);
if (fail) { console.log(failures.join("\n")); process.exit(1); }

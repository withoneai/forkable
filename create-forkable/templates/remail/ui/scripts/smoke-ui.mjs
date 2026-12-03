// Browser smoke test for the whole app.
// Drives the running app on the Acme sample and asserts the launch-blocking fixes and every new surface.
//
//   node scripts/smoke-ui.mjs                 light and dark
//   node scripts/smoke-ui.mjs dark            one theme
//
// Env: REMAIL_URL (default http://localhost:5181), REMAIL_STATE (a Playwright storage
// state with the session cookie, default /tmp/remail-design-shots/state.json; without
// it the test opens the sample itself), PLAYWRIGHT_DIR (playwright-core's folder),
// REMAIL_ONLY (a regex on check names, to run a few of them while working on one).
//
// What it sends and changes. RSVP, Add VIP and a reply's Send are intercepted (the
// test only checks the key reached the server call). Compose's Send is real once:
// the sample answers it from a recording, so no mail leaves. Done, Clear lane, a
// pin, a move and its sender rule, a never-file rule and a review correction are
// all taken back; filing goes to Suggest and Off and back to On; the Today rail
// toggle is pressed twice. Anything the server cannot be asked to do twice (a
// partial filing, a refused send, a sign-in that cannot send, an address that
// cannot be confirmed, a thread deleted in the mailbox) is answered by the test
// itself with page.route, and says so where it does.
//
// Left changed, on purpose, per theme: two filed threads are brought back (it is
// how Undo in Filed and the never-file rule are proven), three threads are checked
// in Check Remail's work (it needs four waiting, so a sample runs dry after about
// seven runs: open a fresh one), the newsletters t22 and t24 end up unsubscribed
// and their senders screened out, and the voice is learned from sent mail.
//
// The sample files every candidate on its first pass, so the Suggest flow runs on
// two real rows from Other served as suggestions; the mode switch itself is real.
import fs from "node:fs";
import { createRequire } from "node:module";

const BASE = process.env.REMAIL_URL ?? "http://localhost:5181";
const STATE = process.env.REMAIL_STATE ?? "/tmp/remail-design-shots/state.json";
const PW = process.env.PLAYWRIGHT_DIR ?? "/tmp/tc-shots/node_modules/playwright-core";
const require = createRequire(`${PW}/`);
// The folder is either playwright-core itself or a folder that holds it.
const { chromium } = fs.existsSync(`${PW}/package.json`) ? require(PW) : require(`${PW}/playwright-core`);
const themes = (process.argv[2] ?? "light,dark").split(",");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const failures = [];
// REMAIL_ONLY=<regex> runs only the checks whose name matches, for a quick look at one of them. A full run sets nothing.
const ONLY = process.env.REMAIL_ONLY ? new RegExp(process.env.REMAIL_ONLY, "i") : null;
async function check(theme, name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  try { await fn(); pass++; console.log(`ok    [${theme}] ${name}`); }
  catch (e) { fail++; failures.push(`[${theme}] ${name}: ${String(e.message ?? e).split("\n")[0]}`); console.log(`FAIL  [${theme}] ${name}: ${String(e.message ?? e).split("\n")[0]}`); }
}
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch({ channel: "chrome", headless: true });

for (const theme of themes) {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 800 }, colorScheme: theme, timezoneId: "Asia/Qatar",
    storageState: fs.existsSync(STATE) ? STATE : undefined,
  });
  await ctx.addInitScript((t) => { try { localStorage.setItem("remail.theme", t); localStorage.setItem("remail.chat.open", "0"); } catch {} }, theme);
  // Notification permission: counted, and answered yes, so the test can prove it is asked for only from the switch.
  await ctx.addInitScript(() => {
    window.__askedToNotify = 0;
    let perm = "default";
    window.Notification = class { constructor() {} close() {} static get permission() { return perm; } static requestPermission() { window.__askedToNotify++; perm = "granted"; return Promise.resolve("granted"); } };
  });
  const page = await ctx.newPage();
  const api = async (path) => (await ctx.request.get(`${BASE}/api/v1${path}`)).json();
  const go = async (path, wait = 700) => { await page.goto(BASE + path); await page.waitForLoadState("domcontentloaded"); await sleep(wait); };
  const size = async (w, h) => { await page.setViewportSize({ width: w, height: h }); await sleep(250); };
  const esc = async () => { await page.keyboard.press("Escape"); await sleep(200); };
  const dialog = (name) => page.locator(`[role="dialog"][aria-label="${name}"]`);
  const path = () => new URL(page.url()).pathname;

  // The sample: use the session we were given, or open one.
  let me = await api("/me");
  if (!me.mailboxes?.length) {
    await go("/start", 1500);
    await page.getByRole("button", { name: /sample/i }).first().click();
    for (let i = 0; i < 120; i++) { me = await api("/me"); if (me.mailboxes?.length) break; await sleep(1000); }
  // These checks are about Next and the inbox with first-run tips off; smoke-onboarding.mjs covers tips on (docs/ONBOARDING.md).
  await page.request.post(`${BASE}/api/v1/onboarding`, { data: { tipsOff: true }, headers: { origin: BASE } });
  }
  const MB = me.mailboxes[0].id;
  const lane = async (l) => (await api(`/mailboxes/${MB}/inbox?lane=${l}`));
  // A sample opened just now exists before it is sorted: wait for the lanes, as the other suites do.
  for (let i = 0; i < 120; i++) { const g = await lane("goals"); if (g.rows?.length && !g.judging) break; await sleep(1000); }
  const goals = await lane("goals"), vip = await lane("vip"), screener = await lane("screener"), reply = await lane("reply");
  const goalsThread = goals.rows.find((r) => r.hasDraft && !r.vip)?.threadId ?? goals.rows[0].threadId;
  const draftThread = vip.rows.find((r) => r.hasDraft)?.threadId ?? goalsThread;
  const screenerThread = screener.rows[0]?.threadId;
  const inviteThread = goals.rows.concat(vip.rows, reply.rows).find((r) => r.invite)?.threadId;

  // Calls the test must not let through, recorded so a key press can be proven.
  const hits = { actions: [], rsvp: 0, send: 0 };
  const allow = { move: false, compose: false };
  const post = async (path, data) => (await ctx.request.post(`${BASE}/api/v1${path}`, { data })).json();
  const until = async (fn, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return v; await sleep(250); } };
  const refuse = (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "smoke", message: "Stopped by the smoke test." } }) });
  await page.route(/\/threads\/[^/]+\/actions$/, async (route) => {
    const body = route.request().postDataJSON?.() ?? {};
    if (body.action === "add_vip" || (body.action === "move" && !allow.move) || body.action === "reply_later") { hits.actions.push(body.action); return refuse(route); }
    return route.continue();
  });
  await page.route(/\/events\/[^/]+\/rsvp$/, (route) => { hits.rsvp++; return refuse(route); });
  await page.route(/\/drafts\/[^/]+\/send$/, (route) => { hits.send++; return refuse(route); });
  await page.route(/\/compose(\/send)?$/, (route) => (allow.compose ? route.continue() : refuse(route)));

  // ---- 06, 07: the reason chip ------------------------------------------------------
  await check(theme, "chip is visible at 1280 and names the goal", async () => {
    await size(1280, 800); await go("/inbox/goals", 900);
    const chips = await page.locator('[role="option"] [data-reason]:visible').allInnerTexts();
    must(chips.length >= 3, `only ${chips.length} chips visible`);
    must(!chips.some((c) => /^(goal|goals|remail drafted)$/i.test(c.trim())), `a chip repeats the lane or says Remail drafted: ${chips.join(", ")}`);
  });
  await check(theme, "chip is visible at 1024", async () => {
    await size(1024, 768); await go("/inbox/goals", 900);
    must(await page.locator('[role="option"] [data-reason]:visible').count() >= 3, "no chips at 1024");
    await size(1280, 800);
  });
  await check(theme, "no chip repeats the lane in VIPs, Needs reply, New senders", async () => {
    for (const [l, word] of [["vip", /^vip$/i], ["reply", /^needs reply$/i], ["screener", /^new sender$/i]]) {
      await go(`/inbox/${l}`, 700);
      const chips = await page.locator('[role="option"] [data-reason]:visible').allInnerTexts();
      must(!chips.some((c) => word.test(c.trim())), `${l} shows its own lane as a chip`);
    }
  });

  // ---- 04: a thread opened from elsewhere sits beside its own lane ------------------
  await check(theme, "thread opened from another lane shows its own lane", async () => {
    await go("/inbox/vip", 700);
    await go(`/thread/${goalsThread}`, 1200);
    const h1 = (await page.locator('section[aria-label$=" lane"] h1').innerText()).trim();
    must(/^Goals/.test(h1), `list header says "${h1}"`);
    const active = await page.locator('nav[aria-label="Lanes"] [data-active]').allInnerTexts();
    must(active.length === 1 && /Goals/.test(active[0]), `sidebar highlights ${JSON.stringify(active)}`);
    const sel = await page.locator('[role="option"][aria-selected="true"]').getAttribute("data-thread");
    must(sel === goalsThread, "the selected row is another thread");
    const lanes = await page.locator('[role="option"]').count();
    must(lanes === goals.rows.length, `the list has ${lanes} rows, Goals has ${goals.rows.length}`);
  });

  // ---- 05: the thread header ----------------------------------------------------------
  const headerOverlap = () => page.evaluate(() => {
    const h = document.querySelector('section[aria-label="Thread"] header');
    if (!h) return "no thread header";
    if (h.scrollWidth > h.clientWidth + 1) return `header overflows by ${h.scrollWidth - h.clientWidth}px`;
    const hr = h.getBoundingClientRect();
    const els = [...h.querySelectorAll("button, span.truncate")].filter((e) => e.getClientRects().length && !e.closest("[role=menu]") && !e.parentElement.closest("button"));
    const rs = els.map((e) => e.getBoundingClientRect());
    for (const r of rs) if (r.left < hr.left - 1 || r.right > hr.right + 1 || r.height > hr.height) return "an item leaves the header or wraps";
    for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
      const a = rs[i], b = rs[j];
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) return `items ${i} and ${j} overlap`;
    }
    return null;
  });
  for (const [w, h] of [[1280, 800], [1024, 768], [390, 844]]) {
    await check(theme, `thread header does not overlap at ${w}`, async () => {
      await size(w, h);
      for (const t of [screenerThread, inviteThread, draftThread].filter(Boolean)) {
        await go(`/thread/${t}`, 1100);
        const bad = await headerOverlap();
        must(!bad, `${t.split(":").pop()}: ${bad}`);
      }
    });
  }
  await size(1280, 800);

  // ---- 08: Why it's here reads as a sentence ----------------------------------------------
  await check(theme, "Why it's here is a plain sentence, with no rule text", async () => {
    await go(`/thread/${draftThread}`, 1100);
    const s = (await page.locator('[data-why="sentence"]').innerText()).trim();
    must(s.length > 12 && /\.$/.test(s), `sentence is "${s}"`);
    must(!/jev|probability|vip:|goals:|reply:/i.test(s), `raw rule text: "${s}"`);
    const box = await page.locator('[data-why="sentence"]').evaluate((e) => e.scrollWidth <= e.clientWidth + 1);
    must(box, "the sentence is cut off");
  });

  // ---- 02, 13: every key on the sheet fires ---------------------------------------------
  // Hand off's keys (Shift H, G W) are pressed by scripts/smoke-handoff.mjs, which owns that feature's checks.
  const covered = new Set(["Shift H", "G W"]);
  const key = async (name, combo, fn) => { covered.add(name); await check(theme, `key ${name}`, async () => { await fn(combo); }); };
  const press = async (k) => { await page.keyboard.press(k); await sleep(350); };
  const seq = async (a, b) => { await page.keyboard.press(a); await sleep(80); await page.keyboard.press(b); await sleep(500); };

  await go("/inbox/goals", 900);
  const activeRow = () => page.locator('[role="listbox"]').getAttribute("aria-activedescendant");
  let first = await activeRow();
  await key("J", "j", async (k) => { await press(k); must((await activeRow()) !== first, "selection did not move"); });
  await key("K", "k", async (k) => { await press(k); must((await activeRow()) === first, "selection did not move back"); });
  await key("Enter", "Enter", async (k) => { await press(k); must(path().startsWith("/thread/"), `still on ${path()}`); });
  await key("Esc", "Escape", async (k) => { await press(k); must(path() === "/inbox/goals", `went to ${path()}`); });

  await go("/inbox/reply", 900);
  const toasts = () => page.locator('[aria-label="Notifications"] [role="status"]');
  await key("E", "e", async (k) => {
    await press("j"); await press(k);
    must(await toasts().count() === 1, "expected one toast");
    must(/Done/.test(await toasts().first().innerText()) && /Undo/.test(await toasts().first().innerText()), "no Done toast with Undo");
  });
  await key("Z", "z", async (k) => {
    await press(k); await sleep(500);
    must(await toasts().count() === 1, `${await toasts().count()} toasts after undo, expected one`);
    must(/Back in Needs reply/.test(await toasts().first().innerText()), `toast says "${await toasts().first().innerText()}"`);
    must(await page.locator('[role="option"]').count() === reply.rows.length, "the thread did not come back");
  });

  await go(`/thread/${draftThread}`, 1200);
  await key("R", "r", async (k) => { await press(k); must(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "Draft reply"), "the draft is not focused"); });
  await key("⌘ Enter", "Meta+Enter", async (k) => { await press(k); await sleep(500); must(hits.send === 1, "Send was not called from the reply box"); await page.evaluate(() => document.activeElement?.blur()); });
  await key("⌘ Shift A", "Meta+Shift+a", async (k) => { await press(k); await sleep(500); must(await dialog("Offer times").isVisible(), "Offer times did not open"); await esc(); });
  await key("H", "h", async (k) => {
    await press(k);
    const items = await page.locator('[role="menu"] [role="menuitem"]').allInnerTexts();
    must(items.length === 3 && /later today/i.test(items[0]) && !items.some((i) => /reply later/i.test(i)), `snooze menu is ${JSON.stringify(items)}`);
    await esc();
  });
  await check(theme, "Reply later is not its own button", async () => {
    must(await page.locator('section[aria-label="Thread"] header button[aria-label*="eply later"]').count() === 0, "a Reply later button is still in the header");
  });
  await go(`/thread/${goalsThread}`, 1200);
  await key("V", "v", async (k) => { await press(k); must(hits.actions.includes("add_vip"), "Add VIP was not called"); });
  await key("Shift U", "Shift+u", async (k) => { await press(k); must(hits.actions.includes("move"), "Move to Other was not called"); });


  // ==== The production pass: closing the loop, money, pins, moves, the brief, voice, files ====
  const T = (id) => `${MB}:${id}`;
  const optionIds = () => page.locator('[role="option"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-thread")));
  const toastText = async () => ((await toasts().count()) ? (await toasts().first().innerText()).replace(/\s+/g, " ").trim() : "");
  const toastButton = (name) => toasts().first().getByRole("button", { name });
  const selectRow = async (laneKey, threadId) => {
    await go(`/inbox/${laneKey}`, 900);
    const ids = await optionIds();
    const i = ids.indexOf(threadId);
    must(i >= 0, `${threadId.split(":").pop()} is not in ${laneKey}`);
    for (let n = 0; n < i; n++) { await page.keyboard.press("j"); await sleep(60); }
    await sleep(200);
    must((await activeRow()) === `row-${threadId}`, "the row is not selected");
  };
  const stateOf = async (threadId) => (await api(`/mailboxes/${MB}/threads/${threadId}`)).state;

  // ---- 1. Done archives, Undo brings it back ---------------------------------------------
  await check(theme, "Done archives the thread and Undo puts it back", async () => {
    const id = reply.rows[reply.rows.length - 1].threadId;
    await selectRow("reply", id);
    await press("e"); await sleep(700);
    must(/^Done/.test(await toastText()) && /Undo/.test(await toastText()), `toast says "${await toastText()}"`);
    const done = await stateOf(id);
    must(done.done && done.doneReason === "Marked done", `state is ${done.done}, ${done.doneReason}`);
    must(done.archived, "the thread was not archived in the mailbox");
    await toastButton(/Undo/).click(); await sleep(900);
    const back = await stateOf(id);
    must(!back.done && !back.archived, "Undo did not reopen and unarchive it");
    must((await optionIds()).includes(id), "the row did not come back");
  });

  // ---- 1. Clear lane, in Other only --------------------------------------------------------
  await key("Shift E", "Shift+e", async (k) => {
    await go("/inbox/goals", 800);
    must(await page.locator("[data-clear-lane]").count() === 0, "Clear lane shows outside Other");
    await go("/inbox/other", 900);
    const before = await optionIds();
    const other = await lane("other");
    // Money that is still open stays. A paid receipt is finished business and clears with the rest.
    const stay = other.rows.filter((r) => r.pinned || r.moneyOpen).length;
    must(before.length - stay >= 1, "nothing in Other can be cleared");
    must(await page.locator("[data-clear-lane]").isVisible(), "no Clear lane button in Other");
    await press(k);
    const t = await until(toastText);
    must(new RegExp(`^Cleared ${before.length - stay} from Other`).test(t), `toast says "${t}"`);
    must(stay === 0 || /kept \d+ that (is|are) pinned or (has|have) money still open/.test(t), `the toast does not say what was kept: "${t}"`);
    must((await until(async () => (await optionIds()).length === stay)), `${(await optionIds()).length} rows left, expected the ${stay} pinned or open money ones`);
    await sleep(600); await press("z"); await sleep(1500);
    must(/Back in Other/.test(await toastText()), `toast says "${await toastText()}"`);
    const after = await until(async () => { const ids = await optionIds(); return ids.length === before.length ? ids : null; });
    must(after && before.every((id) => after.includes(id)), "Undo did not restore every row");
  });

  // ---- 3. Money or signature -----------------------------------------------------------------
  await check(theme, "a money thread shows its chip in the row, the header and the why", async () => {
    const m = reply.rows.find((r) => r.money && !r.handoff) ?? vip.rows.find((r) => r.money && !r.handoff);
    must(m, "the sample has no money thread");
    await go(`/inbox/${m.lane}`, 900);
    const chip = page.locator(`[data-thread="${m.threadId}"] [data-money]:visible`);
    must(await chip.count() === 1, "no money chip on the row");
    must(/^(Money|Sign)$/.test((await chip.innerText()).trim()), `chip says "${await chip.innerText()}"`);
    // It leads: a money row never shows a goal or VIP chip instead.
    // A thread back from a hand-off says so instead (docs/HANDOFF.md); its money still shows under the subject.
    const lead = await page.locator('[role="option"]').evaluateAll((els) => els.filter((e) => e.querySelector("[data-reason]")).map((e) => [!!e.querySelector("[data-money]") || !!e.querySelector("[data-handoff]"), e.getAttribute("data-thread")]));
    const flagged = new Set((await lane(m.lane)).rows.filter((r) => r.money).map((r) => r.threadId));
    must(lead.every(([isMoney, id]) => !flagged.has(id) || isMoney), "a money thread shows another chip");
    await go(`/thread/${m.threadId}`, 1200);
    must(await page.locator('section[aria-label="Thread"] h1 + p [data-money]').count() === 1, "no money chip under the subject");
    const why = (await page.locator('[data-why="sentence"]').innerText()).trim();
    must(/Remail never files money, signatures or legal deadlines/.test(why), `why says "${why}"`);
  });

  // ---- 4. Pin ---------------------------------------------------------------------------------
  await key("P", "p", async (k) => {
    const id = goals.rows[2].threadId, subject = goals.rows[2].subject;
    await selectRow("goals", id);
    await press(k); await sleep(900);
    must(/^Pinned/.test(await toastText()), `toast says "${await toastText()}"`);
    must((await optionIds())[0] === id, "the pinned thread does not lead the lane");
    must(await page.locator('[data-group="pinned"]').isVisible(), "no Pinned label");
    must(await page.locator(`[data-thread="${id}"] [data-pin="on"]:visible`).count() === 1, "no pin on the row");
    await go(`/thread/${id}`, 1100);
    must(await page.locator('[data-pin-thread][aria-pressed="true"]').count() === 1, "the header pin is not on");
    await page.getByRole("button", { name: /Why it's here/ }).click(); await sleep(300);
    must((await page.locator('[data-why="lead"]').allInnerTexts()).some((l) => /You pinned this\. Remail will not file it\./.test(l)), "the why does not say it is pinned");
    await go("/brief", 1500);
    const pinned = page.locator('[data-brief-section="pinned"]');
    must(await pinned.count() === 1 && (await pinned.innerText()).includes(subject), "the pinned thread is not in the brief");
    const first = await page.locator("[data-brief-section]").first().getAttribute("data-brief-section");
    must(first === "pinned", `the brief starts with ${first}`);
    await selectRow("goals", id);
    await press(k); await sleep(900);
    must(/^Unpinned/.test(await toastText()), `toast says "${await toastText()}"`);
    must(!(await stateOf(id)).pinned, "the thread is still pinned");
    must(await page.locator('[data-group="pinned"]').count() === 0, "the Pinned label stays with no pins");
  });

  // ---- 5. A sticky move, the sender rule, and handing the thread back ------------------------
  await key("Shift M", "Shift+m", async (k) => {
    allow.move = true;
    try {
      const row = (await lane("other")).rows.find((r) => !r.money && !r.pinned && r.screen === "pass");
      must(row, "no plain thread in Other to move");
      const id = row.threadId, who = row.from.name, email = row.from.email.toLowerCase();
      await selectRow("other", id);
      await press(k);
      const items = await page.locator('[role="menu"] [role="menuitem"]').allInnerTexts();
      must(items.length >= 4 && /VIPs/.test(items[0]) && /Goals/.test(items[1]), `the lane menu is ${JSON.stringify(items)}`);
      await press("2"); await sleep(900);
      must(new RegExp(`^Moved to Goals · Always for ${who}\\?`).test(await toastText()), `toast says "${await toastText()}"`);
      await toastButton("Always").click(); await sleep(1200);
      must(new RegExp(`Mail from ${who} now goes to Goals`).test(await toastText()), `toast says "${await toastText()}"`);
      const moved = await stateOf(id);
      must(moved.lane === "goals" && moved.manualLane === "goals", `lane is ${moved.lane}, manual ${moved.manualLane}`);
      await toastButton("Manage").click(); await sleep(1100);
      must(path() === "/settings/filing", `Manage went to ${path()}`);
      const rule = page.locator(`[data-rule="${email}"]`);
      must(await rule.count() === 1 && /Goals/.test(await rule.innerText()), "the rule is not listed in Settings, Filing");
      await rule.getByRole("button", { name: /Remove/ }).click(); await sleep(200);
      await rule.getByRole("button", { name: "Remove this rule?" }).click(); await sleep(1200);
      must(await page.locator(`[data-rule="${email}"]`).count() === 0, "the rule is still listed");
      must(!(await api(`/mailboxes/${MB}/sender-lanes`)).overrides.some((o) => o.email === email), "the rule is still stored");
      // The thread itself stays where it was put, and says so. Then it is handed back.
      await go(`/thread/${id}`, 1200);
      must(/You moved this to Goals/.test(await page.locator('[data-why="sentence"]').innerText()), "the why does not say it was moved");
      await page.getByRole("button", { name: /Why it's here/ }).click(); await sleep(300);
      await page.locator("[data-hand-back]").click(); await sleep(1300);
      must(/^Remail sorted it into Other/.test(await toastText()), `toast says "${await toastText()}"`);
      const back = await stateOf(id);
      must(back.lane === "other" && back.manualLane === null, `lane is ${back.lane}, manual ${back.manualLane}`);
    } finally { allow.move = false; }
  });

  // ---- 2. Filing: the Filed screen, Undo, the three modes -------------------------------------
  await check(theme, "Filed lists what Remail filed with a reason, and Undo puts one back", async () => {
    await go("/filed", 1300);
    must(path().startsWith("/filed"), `went to ${path()}`);
    const tabs = await page.locator('[role="tab"]').allInnerTexts();
    must(tabs.length === 3 && /Filed for you/.test(tabs[0]) && /Closed elsewhere/.test(tabs[1]) && /Done/.test(tabs[2]), `tabs are ${JSON.stringify(tabs)}`);
    const filed = (await api(`/mailboxes/${MB}/filed?since=${new Date(Date.now() - 6 * 86400000).toISOString()}`)).rows;
    must(filed.length >= 1, "nothing is filed on the sample");
    must((await optionIds()).length === filed.length, `${(await optionIds()).length} rows, the server has ${filed.length}`);
    const reasons = await page.locator("[data-reason-line]").allInnerTexts();
    must(reasons.every((r) => /\.$/.test(r.trim()) && !/not about money|probability/i.test(r)), `a reason is not a plain sentence: ${reasons.find((r) => !/\.$/.test(r.trim()))}`);
    const target = filed[filed.length - 1];
    const row = page.locator(`[data-thread="${target.threadId}"]`);
    await row.scrollIntoViewIfNeeded(); await row.hover();
    await row.locator("[data-bring-back]").click(); await sleep(1300);
    must(new RegExp(`^Back in `).test(await toastText()), `toast says "${await toastText()}"`);
    const st = await stateOf(target.threadId);
    must(!st.done && st.keepOpen, "the thread was not reopened");
    must((await lane(st.lane)).rows.some((r) => r.threadId === target.threadId), "the thread is not back in its lane");
    must(!(await optionIds()).includes(target.threadId), "the row is still in Filed");
  });
  await check(theme, "Filed, Done tab lists what you closed, with Bring back", async () => {
    const id = reply.rows[reply.rows.length - 1].threadId;
    await post(`/mailboxes/${MB}/threads/${id}/actions`, { action: "done" });
    await go("/filed/done", 1300);
    const row = page.locator(`[data-thread="${id}"]`);
    must(await row.count() === 1, "the done thread is not listed");
    // On the Done tab every row was marked done by you, so no row says so.
    must(!/You marked this done/.test(await row.innerText()), `the row says "${(await row.innerText()).replace(/\s+/g, " ")}"`);
    await row.hover(); await row.locator("[data-bring-back]").click(); await sleep(1200);
    must(!(await stateOf(id)).done, "Bring back did not reopen it");
  });
  await check(theme, "Suggest: a quiet line in the lane, the Suggested tab, File one, the offer to turn it on", async () => {
    await go("/settings/filing", 1000);
    await page.getByRole("radio", { name: "Suggest" }).click(); await sleep(1000);
    must((await api(`/mailboxes/${MB}/settings`)).autoFile === "suggest", "Suggest did not save");
    const reason = "Automated mail, not about money";
    let pending = (await lane("other")).rows.filter((r) => !r.money && !r.pinned).slice(0, 2).map((r) => ({ ...r, autoFile: reason }));
    must(pending.length === 2, "Other has fewer than two plain threads to suggest");
    const filedCalls = [];
    const routes = [
      [/\/filing\/suggestions$/, (route) => route.fulfill({ json: { mode: "suggest", rows: pending } })],
      [/\/inbox\?lane=other/, async (route) => { const res = await route.fetch(); const body = await res.json(); body.rows = body.rows.map((r) => (pending.some((p) => p.threadId === r.threadId) ? { ...r, autoFile: reason } : r)); await route.fulfill({ response: res, json: body }); }],
      [/\/filing\/file$/, (route) => { const ids = route.request().postDataJSON()?.threadIds ?? pending.map((p) => p.threadId); pending = pending.filter((p) => !ids.includes(p.threadId)); filedCalls.push(ids); return route.fulfill({ json: { threadIds: ids } }); }],
    ];
    for (const [re, h] of routes) await page.route(re, h);
    try {
      await page.evaluate(() => localStorage.setItem("remail.filing.tally", JSON.stringify({ agreed: 29, kept: 1, since: new Date().toISOString() })));
      await go("/inbox/other", 1200);
      const line = page.locator("[data-filing-line]");
      must(await line.isVisible() && /Remail would file 2 of these\./.test(await line.innerText()), "no quiet filing line in the lane");
      must(await page.locator('[role="option"] [data-reason]').evaluateAll((els) => els.every((e) => !/file/i.test(e.textContent))), "a candidate row is marked");
      must(/Filed\s*2/.test(await page.locator('nav[aria-label="Lanes"] a[href="/filed"]').innerText()), "the sidebar does not count what is pending");
      await line.getByRole("button", { name: "Review" }).click(); await sleep(1100);
      must(path() === "/filed/suggested", `Review went to ${path()}`);
      must((await page.locator('[role="tab"]').first().innerText()).replace(/\s+/g, " ").trim() === "Suggested 2", "no Suggested tab with its count");
      must((await page.locator("[data-reason-line]").first().innerText()).trim() === "An automated notification. No person is waiting on you." || /newsletter/i.test(await page.locator("[data-reason-line]").first().innerText()), "the reason is not in plain words");
      const offer = page.locator("[data-filing-offer]");
      must(await offer.isVisible() && /You agreed with 29 of 30 suggestions/.test(await offer.innerText()), "no offer to turn filing on");
      await offer.getByRole("button", { name: "Keep suggesting" }).click(); await sleep(300);
      must(await offer.count() === 0, "Keep suggesting did not put the offer away");
      const first = pending[0].threadId;
      await page.locator(`[data-thread="${first}"]`).getByRole("button", { name: "File", exact: true }).click(); await sleep(900);
      must(filedCalls.length === 1 && filedCalls[0].length === 1 && filedCalls[0][0] === first, "File did not ask the server to file that one thread");
      must(/^Filed/.test(await toastText()) && /Undo/.test(await toastText()), `toast says "${await toastText()}"`);
      must((await optionIds()).length === 1, "the filed row is still listed");
    } finally {
      for (const [re, h] of routes) await page.unroute(re, h);
      await page.evaluate(() => localStorage.removeItem("remail.filing.tally"));
    }
  });
  await check(theme, "Filing off shows no filing hints anywhere, and On comes back", async () => {
    await go("/settings/filing", 1000);
    await page.getByRole("radio", { name: "Off" }).click(); await sleep(1000);
    must((await api(`/mailboxes/${MB}/settings`)).autoFile === "off", "Off did not save");
    must(/Remail files nothing\./.test(await page.locator("main").innerText()), "the hint under the mode did not change");
    for (const l of ["other", "screener", "goals"]) {
      await go(`/inbox/${l}`, 800);
      must(await page.locator("[data-filing-line]").count() === 0, `${l} shows a filing line while filing is off`);
    }
    must(!/\d/.test((await page.locator('nav[aria-label="Lanes"] a[href="/filed"]').innerText()).replace("Filed", "")), "the sidebar counts filed mail while filing is off");
    await go("/filed", 1100);
    must(!(await page.locator('[role="tab"]').allInnerTexts()).some((t) => /Suggested/.test(t)), "Suggested shows while filing is off");
    await go("/settings/filing", 900);
    await page.getByRole("radio", { name: "On", exact: true }).click(); await sleep(1200);
    must((await api(`/mailboxes/${MB}/settings`)).autoFile === "on", "On did not save");
  });

  // ---- 8. The brief, as sections ---------------------------------------------------------------
  await check(theme, "the brief is sections in order, with no tiles and no timeline", async () => {
    await go("/brief", 1600);
    const b = await api(`/mailboxes/${MB}/brief`);
    const ids = await page.locator("[data-brief-section]").evaluateAll((els) => els.map((e) => e.getAttribute("data-brief-section")));
    const want = ["pinned", "money", "promised", "vips", "drafts", "followUps", "today"].filter((k) => (k === "today" ? b.today.meetings.length : b.sections[k].length) > 0);
    must(JSON.stringify(ids) === JSON.stringify(want), `sections are ${ids}, expected ${want}`);
    must(ids.includes("money"), "the sample brief has no money section");
    const money = page.locator('[data-brief-section="money"]');
    must((await money.locator("[data-brief-row]").count()) === b.sections.money.length, "the money section does not list every money thread");
    // P0-2. Each thread once, five rows a section at most, no chip that repeats the section's title.
    const rowKeys = await page.locator("[data-brief-row]").evaluateAll((els) => els.map((e) => e.getAttribute("data-brief-row")));
    const threads = rowKeys.map((k) => k.slice(k.indexOf(":") + 1));
    must(new Set(threads).size === threads.length, `a thread is listed twice: ${threads.filter((t, i) => threads.indexOf(t) !== i).map((t) => t.split(":").pop()).join(", ")}`);
    for (const k of ["pinned", "money", "promised", "vips", "drafts", "followUps"]) must(rowKeys.filter((r) => r.startsWith(`${k}:`)).length <= 5, `${k} lists more than five`);
    must(await money.locator("[data-money]").count() === 0 && !/Money\s*$/m.test((await money.locator("[data-brief-row]").allInnerTexts()).join("\n")), "a money row repeats the Money chip under its own title");
    // A draft written today is not "waiting": the fresh sample lists none and says the total once.
    must((await page.locator('[data-brief-section="drafts"]').count()) === (b.sections.drafts.length > 0 ? 1 : 0), "Waiting drafts shows drafts the server did not list");
    must(!/drafted today/i.test(await page.locator('[data-screen="brief"]').innerText()), "the brief lists a draft written today");
    if (b.sections.draftsReady > 0) must(new RegExp(`^${b.sections.draftsReady} drafts? (is|are) ready in your lanes`).test((await page.locator("[data-brief-ready-drafts]").innerText()).trim()), "the brief does not say how many drafts are ready");
    must(await page.getByRole("button", { name: /Write it again/ }).count() === 0, "Write it again is back");
    if (b.sections.filed.count > 0) must(/Filed for you since yesterday: \d+\./.test(await page.locator("[data-brief-closing]").innerText()), "no Filed for you line");
    await press("j"); await press("Enter"); await sleep(700);
    must(path().startsWith("/thread/"), "J then Enter did not open a row of the brief");
  });
  await check(theme, "brief delivery settings: times, notification, email, the VIP interrupt", async () => {
    await go("/settings/general", 1000);
    const box = page.locator("[data-brief-settings]");
    const labels = await box.locator('[role="switch"]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    must(JSON.stringify(labels) === JSON.stringify(["Desktop notification", "Email it to me", "Interrupt me for urgent mail from a VIP"]), `switches are ${JSON.stringify(labels)}`);
    must(/When the brief is written, in Pacific time\./.test(await box.innerText()), "the time row does not name the zone");
    must(await page.getByRole("switch", { name: /Archive in Gmail when I press Done/ }).count() === 1, "no archive switch");
    const asked = await page.evaluate(() => window.__askedToNotify ?? 0);
    must(asked === 0, "the page asked for notification permission on load");
    await page.getByRole("switch", { name: "Desktop notification" }).click(); await sleep(900);
    must(await page.evaluate(() => window.__askedToNotify) === 1, "the switch did not ask the browser for permission");
    let n = (await api(`/mailboxes/${MB}/settings`)).notify;
    must(n.desktop && n.brief && !n.urgentVip, `notify is ${JSON.stringify(n)}`);
    must(await page.getByRole("switch", { name: /Interrupt me/ }).getAttribute("aria-checked") === "false", "the VIP interrupt came on by itself");
    await page.getByRole("switch", { name: "Desktop notification" }).click(); await sleep(900);
    n = (await api(`/mailboxes/${MB}/settings`)).notify;
    must(!n.desktop && n.brief && n.urgentVip, `notify did not go back to in-app only: ${JSON.stringify(n)}`);
  });

  // ---- 9. Your voice -----------------------------------------------------------------------------
  await check(theme, "voice: learn, edit a line, relearn", async () => {
    await go("/settings/writing", 1100);
    const card = page.locator('section[aria-label="Your voice"]');
    const kind = () => card.getAttribute("data-voice");
    const confirm = card.getByRole("button", { name: /edits are replaced/ });
    await card.getByRole("button", { name: /^(Learn from sent mail|Relearn)$/ }).click(); await sleep(250);
    if (await confirm.count()) await confirm.click();
    must(await until(async () => (await kind()) === "learned"), `voice is ${await kind()} after learning`);
    const inputs = card.locator("[data-voice-line] textarea");
    must(await inputs.count() >= 4, `${await inputs.count()} lines learned`);
    must(/Learned \w+ \d+ from your last \d+ sent emails\./.test(await card.locator("[data-voice-status]").innerText()), `status says "${await card.locator("[data-voice-status]").innerText()}"`);
    const was = await inputs.first().inputValue();
    await inputs.first().fill(`${was} Always.`); await inputs.first().blur();
    must(await until(async () => (await kind()) === "edited"), "the edit did not save");
    must(await card.getByText("Edited", { exact: true }).isVisible(), "no Edited mark");
    must((await api(`/mailboxes/${MB}/voice`)).voice.lines[0].endsWith("Always."), "the server does not have the edited line");
    await card.getByRole("button", { name: "Relearn" }).click(); await sleep(250);
    await confirm.click();
    must(await until(async () => (await kind()) === "learned"), "Relearn did not replace the edit");
    must(!(await api(`/mailboxes/${MB}/voice`)).voice.edited, "the profile still says edited");
  });

  // ---- 10. Attachments -----------------------------------------------------------------------------
  await check(theme, "attachments: a paperclip on the row, a chip on the message, a safe download", async () => {
    await go("/inbox/other", 900);
    must(await page.locator(`[data-thread="${T("t43")}"] [aria-label="Has an attachment"]:visible`).count() === 1, "no paperclip on the row");
    await go(`/thread/${T("t43")}`, 1300);
    const chip = page.locator("[data-attachment]").first();
    must(/\.pdf/.test(await chip.innerText()) && /\d+ (B|KB|MB)/.test(await chip.innerText()), `chip says "${await chip.innerText()}"`);
    const att = (await api(`/mailboxes/${MB}/threads/${T("t43")}`)).messages.flatMap((m) => m.attachments)[0];
    const res = await ctx.request.get(`${BASE}${att.url}`);
    must(res.status() === 200, `the file route answered ${res.status()}`);
    must(/^attachment;/.test(res.headers()["content-disposition"] ?? ""), `disposition is ${res.headers()["content-disposition"]}`);
    must(res.headers()["x-content-type-options"] === "nosniff", "no nosniff header");
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 8000 }), chip.click()]);
    must(/\.pdf$/.test(download.suggestedFilename()), `downloaded as ${download.suggestedFilename()}`);
    await go(`/thread/${T("t38")}`, 1300);
    const locked = page.locator("[data-attachment]").first();
    must(await locked.isDisabled(), "a quarantined message's file can be opened");
  });

  // ==== The final pass: accuracy, unsubscribe, a real Send, the final API =========================
  const asJson = (status, body) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
  const posted = [];
  page.on("request", (r) => { if (r.method() !== "GET") posted.push({ method: r.method(), path: new URL(r.url()).pathname.replace("/api/v1", ""), body: (() => { try { return r.postDataJSON(); } catch { return null; } })() }); });
  const since = (n) => posted.slice(n);

  // ---- 11. Check Remail's work -------------------------------------------------------------------
  await check(theme, "Accuracy has no test console: no card without results, and the command lives under Advanced", async () => {
    // P0-7. The API answers { results: null } today, so the card is not there at all.
    must((await api(`/mailboxes/${MB}/accuracy/injections`)).results === null, "the sample has recorded results; this check assumes none");
    await go("/settings/accuracy", 1200);
    const text = await page.locator("main").innerText();
    must(await page.locator('section[aria-label="Injection tests"], section[aria-label="Safety tests"]').count() === 0, "a tests card shows with no results");
    must(!/pnpm|injection|TypeSafe|No test results/i.test(text), `Accuracy still says "${text.match(/pnpm[^\n]*|injection[^\n]*|TypeSafe[^\n]*|No test results[^\n]*/i)?.[0]}"`);
    await go("/settings/advanced", 1000);
    must(!/pnpm/.test(await page.locator("main").innerText()), "the command shows on Advanced before the disclosure is opened");
    await page.getByText("For developers").first().click(); await sleep(300);
    must(/pnpm eval:injections/.test(await page.locator("main").innerText()), "Advanced, For developers does not hold the command");
  });
  await check(theme, "a review session: agree on two, correct one, the score, the thread in its new lane", async () => {
    const before = await api(`/mailboxes/${MB}/accuracy`);
    const waiting = await api(`/mailboxes/${MB}/review`);
    must(waiting.rows.length >= 4, `only ${waiting.rows.length} threads left to check on this sample; open a fresh one`);
    await go("/settings/accuracy", 1200);
    const card = page.locator('section[aria-label="Check Remail\'s work"]');
    await card.locator("[data-check-start]").click(); await sleep(1400);
    must(path() === "/check", `Start went to ${path()}`);
    const progress = async () => (await page.locator("[data-check-progress]").innerText()).trim();
    const current = () => page.locator("[data-check-thread]").getAttribute("data-check-thread");
    must(await progress() === `1 of ${waiting.rows.length}`, `progress says "${await progress()}"`);
    must(/Remail put this in /.test(await page.locator("[data-check-pick]").innerText()), "the screen does not say where Remail put it");
    must(await page.locator('[data-check-lane] >> text="Remail\'s pick"').count() === 1, "Remail's pick is not marked on exactly one lane");
    const a = await current();
    await press("Enter"); await sleep(500);
    must((await current()) !== a && await progress() === `2 of ${waiting.rows.length}`, "Enter did not agree and move on");
    await press("z"); await sleep(300);
    must((await current()) === a, "Z did not go back");
    await press("Enter"); await sleep(400); await press("Enter"); await sleep(600);
    // The third: say Remail was wrong, by number.
    let id = await current();
    let st = await stateOf(id);
    if (st.lane === "screener") { await press("s"); await sleep(400); id = await current(); st = await stateOf(id); }
    const from = st.lane, to = from === "other" ? "reply" : "other";
    await press(String({ vip: 1, goals: 2, reply: 3, other: 4 }[to])); await sleep(1200);
    const moved = await stateOf(id);
    must(moved.lane === to && moved.manualLane === to, `the corrected thread is in ${moved.lane} (manual ${moved.manualLane}), expected ${to}`);
    const acc = await api(`/mailboxes/${MB}/accuracy`);
    must(acc.reviewed === before.reviewed + 3 && acc.agreed === before.agreed + 2, `the server has ${acc.reviewed} reviewed and ${acc.agreed} agreed, from ${before.reviewed} and ${before.agreed}`);
    await page.getByRole("button", { name: "Finish later" }).click(); await sleep(1300);
    must(path() === "/settings/accuracy", `Finish later went to ${path()}`);
    must((await page.locator("[data-accuracy-pct]").innerText()).trim() === `${Math.round((acc.agreed / acc.reviewed) * 100)}%`, `the score says ${await page.locator("[data-accuracy-pct]").innerText()}`);
    must(new RegExp(`Remail agreed with you on ${acc.agreed} of ${acc.reviewed}\\.`).test(await card.innerText()), "the card does not state the count");
    must(await card.locator(`[data-lane-row="${from}"]`).count() === 1, "the lane Remail chose is not in the table");
    must(/^Continue$/.test((await card.locator("[data-check-start]").innerText()).trim()), `the button says "${await card.locator("[data-check-start]").innerText()}"`);
    await go(`/inbox/${to}`, 1000);
    must(moved.done || (await optionIds()).includes(id), "the corrected thread is not in its new lane");
    // Hand it back to the rules, so the sample keeps its shape.
    await post(`/mailboxes/${MB}/threads/${id}/actions`, { action: "move", lane: null });
  });

  // ---- 12. Unsubscribe ---------------------------------------------------------------------------
  const reopen = async (id) => { if ((await stateOf(id)).done) await post(`/mailboxes/${MB}/threads/${id}/actions`, { action: "undo" }); return stateOf(id); };
  // A sender unsubscribed from by an earlier theme's run is let back in, so the button is there to press again.
  const letBackIn = (email) => ctx.request.delete(`${BASE}/api/v1/mailboxes/${MB}/sender-rules/${encodeURIComponent(email.toLowerCase())}?kind=unsubscribed`).catch(() => null);
  const fresh = async (id) => { const st = await reopen(id); await letBackIn(st.from.email); return stateOf(id); };
  /** A newsletter in Other that still offers Unsubscribe, or t23 brought back for the purpose. */
  const openNewsletter = async () => (await lane("other")).rows.find((r) => r.canUnsubscribe) ?? (await fresh(T("t23")));
  await key("U", "u", async (k) => {
    const id = T("t22");
    const st = await fresh(id);
    const t = await api(`/mailboxes/${MB}/threads/${id}`);
    must(t.unsubscribe.available, "the sample newsletter does not offer unsubscribe");
    const who = st.from.name;
    const n = posted.length;
    // From the list, U opens the thread and asks there. Nothing is called until it is confirmed.
    if ((await lane(st.lane)).rows.some((r) => r.threadId === id)) { await selectRow(st.lane, id); await press(k); await sleep(1300); }
    else { await go(`/thread/${id}`, 1300); await press(k); await sleep(400); }
    must(path() === `/thread/${id}`, `U left the page on ${path()}`);
    const armed = page.locator('[data-unsubscribe="armed"]');
    must(await armed.isVisible() && (await armed.innerText()).includes(`Unsubscribe from ${who}?`), "U did not ask before acting");
    must(!since(n).some((r) => /unsubscribe$/.test(r.path)), "the unsubscribe was sent before it was confirmed");
    const hdr = await page.locator('section[aria-label="Thread"] header').evaluate((h) => h.scrollWidth <= h.clientWidth + 1);
    must(hdr, "the question overflows the thread header");
    await press("Escape"); await sleep(300);
    must(await armed.count() === 0 && path() === `/thread/${id}`, "Esc did not take the question back and stay on the thread");
    await press(k); await sleep(300); await press("Enter"); await sleep(1800);
    must(since(n).filter((r) => /\/unsubscribe$/.test(r.path)).length === 1, "Enter did not send exactly one unsubscribe");
    must(new RegExp(`^Unsubscribed from ${who}`).test(await toastText()), `toast says "${await toastText()}"`);
    const after = await stateOf(id);
    must(after.done && after.doneReason === "Unsubscribed", `the thread is ${after.done ? "done" : "open"}, "${after.doneReason}"`);
  });
  await check(theme, "unsubscribe shows only where the email offers it, and U says so elsewhere", async () => {
    await go(`/thread/${goalsThread}`, 1200);
    must(await page.locator("[data-unsubscribe]").count() === 0, "a person's thread offers Unsubscribe");
    await press("u"); await sleep(400);
    must(/^No unsubscribe link in this email/.test(await toastText()), `toast says "${await toastText()}"`);
  });
  await check(theme, "unsubscribe by email: a draft to send. Someone you know: asked, and their mail still reaches you", async () => {
    const id = T("t24");
    const st = await fresh(id);
    await go(`/thread/${id}`, 1300);
    await page.locator('[data-unsubscribe="idle"]').click(); await sleep(300);
    await page.locator('[data-unsubscribe="armed"]').click(); await sleep(1800);
    must(new RegExp(`^An unsubscribe email to ${st.from.name} is in your Gmail Drafts · send it to finish`).test(await toastText()), `toast says "${await toastText()}"`);
    // A sender who was kept: the server says so, the thread stays open and the reason stays readable.
    const open = await reopen(T("t22"));
    const kept = { method: "one_click", ok: true, message: `Unsubscribed from ${open.from.name}. Their other mail still reaches you, because they are on your VIP list.`, url: null, draftId: null, to: null, sender: { name: open.from.name, email: open.from.email }, otherThreadIds: [], senderKept: true, row: open };
    const h = (route) => route.fulfill(asJson(200, kept));
    // t22's sender was unsubscribed from for real above, and the thread says so. Here the rule is left out, so the question can be asked again.
    const noRule = async (route) => { if (route.request().method() !== "GET") return route.fallback(); const res = await route.fetch(); const body = await res.json(); await route.fulfill({ response: res, json: { ...body, rules: body.rules.filter((r) => r.kind !== "unsubscribed") } }); };
    await go(`/thread/${T("t22")}`, 1300);
    must(await page.locator("[data-unsubscribed]").count() === 1 && await page.locator("[data-unsubscribe]").count() === 0, "a sender you unsubscribed from still offers Unsubscribe");
    await press("u"); await sleep(400);
    must(new RegExp(`^You already unsubscribed from ${open.from.name}`).test(await toastText()), `toast says "${await toastText()}"`);
    await page.route(/\/sender-rules$/, noRule);
    await page.route(/\/threads\/[^/]+\/unsubscribe$/, h);
    try {
      await go(`/thread/${T("t22")}`, 1300);
      await press("u"); await sleep(300); await press("u"); await sleep(1200);
      // The strip on the thread carries the reason, so the toast does not say it a second time.
      must(new RegExp(`^Unsubscribed from ${open.from.name}`).test(await toastText()) && !/still reaches you/.test(await toastText()), `toast says "${await toastText()}"`);
      must(path() === `/thread/${T("t22")}`, "the thread closed although the sender was kept");
      must(/because they are on your VIP list\./.test(await page.locator("[data-unsub-note]").innerText()), "the reason the sender was kept is not on the thread");
      // Nothing usable: say it, change nothing.
      await page.unroute(/\/threads\/[^/]+\/unsubscribe$/, h);
      const none = (route) => route.fulfill(asJson(200, { ...kept, method: "none", ok: false, senderKept: false, message: "The sender offers no safe way to unsubscribe." }));
      await page.route(/\/threads\/[^/]+\/unsubscribe$/, none);
      await go(`/thread/${T("t22")}`, 1300);
      await press("u"); await sleep(300); await press("Enter"); await sleep(1000);
      must(/^No unsubscribe link in this email/.test(await toastText()), `toast says "${await toastText()}"`);
      await page.unroute(/\/threads\/[^/]+\/unsubscribe$/, none);
    } finally {
      await page.unroute(/\/sender-rules$/, noRule).catch(() => {});
      await page.unroute(/\/threads\/[^/]+\/unsubscribe$/, h).catch(() => {});
      await post(`/mailboxes/${MB}/threads/${T("t22")}/unsubscribe`, {});
    }
  });

  // ---- Compose really sends ------------------------------------------------------------------------
  const compose = async () => {
    await go("/inbox/vip", 800); await press("w"); await sleep(400);
    const d = dialog("New message");
    await d.getByRole("combobox", { name: "To" }).or(d.locator('input[aria-label="To"]')).first().fill("lena@initech.example");
    await page.keyboard.press(","); await sleep(200);
    await d.locator('input[aria-label="Subject"]').fill("Checking in");
    await d.locator('textarea[aria-label="Message"]').fill("Hi Lena, a short note from the smoke test.");
    return d;
  };
  await check(theme, "Compose sends: Cmd Enter goes to /compose/send, the dialog closes, the toast says Sent", async () => {
    allow.compose = true;
    try {
      const d = await compose();
      const n = posted.length;
      await press("Meta+Enter"); await sleep(1500);
      const calls = since(n).filter((r) => /\/compose/.test(r.path));
      must(calls.length === 1 && /\/compose\/send$/.test(calls[0].path), `the calls were ${JSON.stringify(calls.map((c) => c.path))}`);
      must(JSON.stringify(calls[0].body.to) === '["lena@initech.example"]' && calls[0].body.subject === "Checking in", `the body was ${JSON.stringify(calls[0].body)}`);
      must(!(await d.isVisible()), "the dialog is still open");
      must(/^Sent · to lena@initech\.example/.test(await toastText()), `toast says "${await toastText()}"`);
    } finally { allow.compose = false; }
  });
  await check(theme, "a refused send says so in plain words, keeps the message, and never falls back to Drafts", async () => {
    const h = (route) => route.fulfill(asJson(403, { error: { code: "blocked_by_grant", message: "gmail.send-email is outside the grant" } }));
    await page.route(/\/compose\/send$/, h);
    try {
      const d = await compose();
      const n = posted.length;
      await d.getByRole("button", { name: /^Send/ }).click(); await sleep(1000);
      const alert = await d.locator('[role="alert"]').innerText();
      // P0-9. The refusal is one sentence and one way forward: Update access, which leads to Sign in again.
      must(/^Not sent\. Remail does not have permission to send from this account yet\./.test(alert), `the dialog says "${alert}"`);
      must(await d.locator('[role="alert"] a[href="/access"]').innerText() === "Update access", "the refusal offers no way forward");
      must(!/grant|403|Send it from Gmail/i.test(await d.innerText()), "the dialog shows an internal word or the old fallback");
      must(!since(n).some((r) => /\/compose$/.test(r.path)), "a draft was saved behind the reader's back");
      must(await d.locator('textarea[aria-label="Message"]').inputValue() === "Hi Lena, a short note from the smoke test.", "the message was lost");
      must(await d.getByRole("button", { name: "Save draft" }).isEnabled(), "Save draft is not offered");
      await esc();
    } finally { await page.unroute(/\/compose\/send$/, h); }
  });

  // ---- The final API: held suggestions, partial results, a reopened Done ------------------------------
  await check(theme, "a held suggestion says why, File all leaves it, and a partial filing counts what was really filed", async () => {
    const reason = "Automated mail, not about money";
    const plain = (await lane("other")).rows.filter((r) => !r.money && !r.pinned).slice(0, 3).map((r) => ({ ...r, autoFile: reason, fileHold: null }));
    const heldRow = { ...reply.rows[0], autoFile: 'Paid: the payment receipt for this arrived ("Payment received")', fileHold: "a reply is owed on it" };
    must(plain.length >= 2, "Other has fewer than two plain threads");
    const rows = [...plain, heldRow];
    const routes = [
      [/\/filing\/suggestions$/, (route) => route.fulfill(asJson(200, { mode: "on", rows }))],
      // One thread got new mail in the meantime: the server leaves it and answers the rest.
      [/\/filing\/file$/, (route) => route.fulfill(asJson(200, { threadIds: route.request().postDataJSON().threadIds.slice(0, -1) }))],
      [/\/filed\/undo$/, (route) => route.fulfill(asJson(200, { threadIds: route.request().postDataJSON().threadIds }))],
    ];
    for (const [re, h] of routes) await page.route(re, h);
    try {
      await go("/filed/suggested", 1300);
      must((await page.locator('[role="tab"]').first().innerText()).replace(/\s+/g, " ").trim() === `Suggested ${rows.length}`, "Suggested does not show while filing is On and a suggestion is held");
      const held = page.locator(`[data-thread="${heldRow.threadId}"]`);
      must(/Remail left it for you because a reply is owed on it\./.test(await held.locator("[data-held]").innerText()), `the held row says "${await held.locator("[data-reason-line]").innerText()}"`);
      must(await held.locator("[data-file]").isVisible() && await held.locator("[data-keep]").isVisible(), "the held row does not offer File and Keep");
      const n = posted.length;
      await page.getByRole("button", { name: "File all" }).click(); await sleep(1000);
      const sent = since(n).find((r) => /\/filing\/file$/.test(r.path))?.body?.threadIds ?? [];
      must(sent.length === plain.length && !sent.includes(heldRow.threadId), `File all sent ${JSON.stringify(sent.map((s) => s.split(":").pop()))}`);
      must(new RegExp(`^Filed ${plain.length - 1} of ${plain.length} · 1 has new mail and stayed`).test(await toastText()), `toast says "${await toastText()}"`);
      const m = posted.length;
      await toastButton(/Undo/).click(); await sleep(800);
      const undone = since(m).find((r) => /\/filed\/undo$/.test(r.path))?.body?.threadIds ?? [];
      must(JSON.stringify(undone) === JSON.stringify(sent.slice(0, -1)), `Undo named ${undone.length} threads, the server had filed ${sent.length - 1}`);
    } finally { for (const [re, h] of routes) await page.unroute(re, h); }
  });
  await check(theme, "clearing a lane counts what was really cleared, and Done on a thread with new mail says it stayed open", async () => {
    const h = (route) => route.fulfill(asJson(200, { threadIds: route.request().postDataJSON().threadIds.slice(0, -1) }));
    await page.route(/\/lanes\/other\/done$/, h);
    try {
      await go("/inbox/other", 1000);
      const other = await lane("other");
      const can = other.rows.filter((r) => !r.pinned && !r.moneyOpen).length;
      must(can >= 2, "Other has fewer than two threads to clear");
      await press("Shift+e"); await sleep(1500);
      must(new RegExp(`^Cleared ${can - 1} of ${can} · 1 has new mail and stayed`).test(await toastText()), `toast says "${await toastText()}"`);
    } finally { await page.unroute(/\/lanes\/other\/done$/, h); }
    const id = reply.rows[reply.rows.length - 1].threadId;
    const row = await stateOf(id);
    const d = (route) => (route.request().postDataJSON()?.action === "done" ? route.fulfill(asJson(200, { ...row, done: false })) : route.fallback());
    await page.route(/\/threads\/[^/]+\/actions$/, d);
    try {
      await selectRow("reply", id);
      await press("e"); await sleep(1200);
      must(/^Still open · new mail just arrived on it/.test(await toastText()), `toast says "${await toastText()}"`);
      must((await until(async () => (await optionIds()).includes(id))), "the thread did not come back to its lane");
    } finally { await page.unroute(/\/threads\/[^/]+\/actions$/, d); }
  });

  // ---- Sender rules: never file, from Undo ------------------------------------------------------------
  await check(theme, "Undo in Filed offers Always for this sender; the rule is listed in Settings and can be removed", async () => {
    const filed = (await api(`/mailboxes/${MB}/filed?since=${new Date(Date.now() - 6 * 86400000).toISOString()}`)).rows;
    const rules = (await api(`/mailboxes/${MB}/sender-rules`)).rules;
    const target = filed.find((r) => !rules.some((x) => x.email === r.from.email.toLowerCase()));
    must(target, "nothing filed on the sample to undo");
    const email = target.from.email.toLowerCase(), who = target.from.name;
    await go("/filed/filed", 1300);
    const row = page.locator(`[data-thread="${target.threadId}"]`);
    await row.scrollIntoViewIfNeeded(); await row.hover();
    await row.locator("[data-bring-back]").click(); await sleep(1300);
    must(new RegExp(`^Back in .* · Always keep mail from ${who}\\?`).test(await toastText()), `toast says "${await toastText()}"`);
    await sleep(400); await toastButton("Always").click(); await sleep(1300);
    must(new RegExp(`^Remail will never file mail from ${who}`).test(await toastText()), `toast says "${await toastText()}"`);
    const made = (await api(`/mailboxes/${MB}/sender-rules`)).rules.find((x) => x.kind === "neverFile" && x.email === email);
    must(made && made.createdAt && made.threadCount >= 1, `the server has ${JSON.stringify(made)}`);
    await toastButton("Manage").click(); await sleep(1200);
    must(path() === "/settings/filing", `Manage went to ${path()}`);
    const rule = page.locator(`[data-rule="${email}"][data-rule-kind="neverFile"]`);
    const text = (await rule.innerText()).replace(/\s+/g, " ");
    must(/Never filed/.test(text) && /\d+ threads?/.test(text) && /since \w+ \d+/.test(text), `the rule row says "${text}"`);
    await rule.getByRole("button", { name: /Remove/ }).click(); await sleep(200);
    await rule.getByRole("button", { name: "Remove this rule?" }).click(); await sleep(1200);
    must(await rule.count() === 0, "the rule is still listed");
    must(!(await api(`/mailboxes/${MB}/sender-rules`)).rules.some((x) => x.kind === "neverFile" && x.email === email), "the rule is still stored");
  });

  // ---- Goals: the re-sort line. Voice: six lines of 140 -------------------------------------------------
  await check(theme, "changing a goal says how many open threads are being sorted again", async () => {
    const h = async (route) => { if (route.request().method() !== "PUT") return route.fallback(); const res = await route.fetch(); await route.fulfill({ response: res, json: { ...(await res.json()), rejudge: { queued: 42, skipped: 3 } } }); };
    await page.route(/\/goals\/[^/]+$/, h);
    try {
      await go("/settings/goals", 1100);
      must(await page.locator("[data-resort]").count() === 0, "the line shows before anything changed");
      const title = page.locator('input[aria-label="Goal title"]').first();
      const was = await title.inputValue();
      await title.fill(`${was} `); await title.blur(); await sleep(1000);
      must((await page.locator("[data-resort]").innerText()).replace(/\s+/g, " ").trim() === "Re-sorting 42 open threads. 3 older or closed ones keep their place.", `the line says "${await page.locator("[data-resort]").innerText().catch(() => "")}"`);
      must(await toasts().count() === 0, "a toast came up for it too");
    } finally { await page.unroute(/\/goals\/[^/]+$/, h); }
  });
  await check(theme, "voice: a line stops at 140 characters with a count, and the sixth line is the last", async () => {
    await go("/settings/writing", 1100);
    const card = page.locator('section[aria-label="Your voice"]');
    const lines = card.locator("[data-voice-line] textarea");
    must(await lines.count() >= 4, "no learned lines to edit");
    await lines.first().click();
    await lines.first().fill("x".repeat(200));
    must((await lines.first().inputValue()).length === 140, `the line holds ${(await lines.first().inputValue()).length} characters`);
    must((await card.locator("[data-voice-count]").innerText()).trim() === "140 of 140", `the count says "${await card.locator("[data-voice-count]").innerText()}"`);
    await page.keyboard.press("Escape"); await sleep(200);
    const add = card.getByRole("button", { name: "Add a line" });
    for (let i = await lines.count(); i < 6; i++) { await add.click(); await lines.nth(i).fill(`Line ${i + 1} for the limit.`); }
    // At six the card does not open on a warning: the limit is said only when a seventh is asked for.
    must(await lines.count() === 6 && await card.locator("[data-voice-limit]").count() === 0, `${await lines.count()} lines, and the limit shows before anyone asked for a seventh`);
    await add.click(); await sleep(300);
    must(await lines.count() === 6, "a seventh line was added");
    must(/Remail keeps 6 lines\. Remove one to add another\./.test(await card.locator("[data-voice-limit]").innerText()), `the limit says "${await card.locator("[data-voice-limit]").innerText()}"`);
    await post(`/mailboxes/${MB}/voice/relearn`, {});
  });

  // ---- What the sign-in allows ----------------------------------------------------------------------------
  await check(theme, "a sign-in that cannot send or open files: Email it to me, Send and attachments say so before a click fails", async () => {
    const h = async (route) => {
      const res = await route.fetch(); const body = await res.json();
      body.grant.scopesFrom = "grant";
      body.grant.scopes = body.grant.scopes.map((s) => (["gmail.send-email", "gmail.get-attachment"].includes(s.action) ? { ...s, granted: false } : s));
      await route.fulfill({ response: res, json: body });
    };
    await page.route(/\/api\/v1\/mailboxes\/[^/]+\/access$/, h);
    try {
      await go("/settings/general", 1200);
      const row = page.locator('[data-email-brief="off"]');
      must(await row.count() === 1 && await page.getByRole("switch", { name: "Email it to me" }).isDisabled(), "Email it to me is not disabled");
      must(/Remail does not have permission to send from this account yet\./.test(await page.locator("[data-brief-settings]").innerText()), "the row does not say why");
      await go(`/thread/${T("t43")}`, 1400);
      must(await page.locator("[data-attachment]").first().isDisabled(), "the attachment chip can still be pressed");
      must((await page.locator("[data-attachments-off]").innerText()).trim() === "Remail needs permission to open files. Update access" && await page.locator('[data-attachments-off] a[href="/access"]').count() === 1, "the chips do not say what is missing and where to fix it");
      await go("/inbox/vip", 800); await press("w"); await sleep(600);
      const d = dialog("New message");
      must(/Remail does not have permission to send from this account yet\. Update access/.test(await d.locator("[data-no-send]").innerText()), "Compose does not say sending is not allowed");
      await esc();
      await go("/access", 1300);
      must(/Not allowed by your sign-in/.test(await page.locator("main, body").first().innerText()), "Access does not list what the sign-in lacks");
    } finally { await page.unroute(/\/api\/v1\/mailboxes\/[^/]+\/access$/, h); }
  });
  await check(theme, "emailing the brief: an address that cannot be confirmed says so, and nothing is sent", async () => {
    const before = (await api(`/mailboxes/${MB}/settings`)).notify;
    const h = (route) => route.fulfill(asJson(403, { error: { code: "address_unconfirmed", message: "The mail provider's profile does not name the stored address." } }));
    await page.route(/\/brief\/email$/, h);
    try {
      await go("/settings/general", 1200);
      const sw = page.getByRole("switch", { name: "Email it to me" });
      if ((await sw.getAttribute("aria-checked")) !== "true") { await sw.click(); await sleep(900); }
      await page.getByRole("button", { name: "Send today's brief" }).click(); await sleep(900);
      must(/^Not sent · Remail could not check that dana@acme\.com is yours/.test(await toastText()), `toast says "${await toastText()}"`);
      must(/Remail could not check that dana@acme\.com is yours, so it sent nothing\./.test(await page.locator("[data-brief-settings]").innerText()), "the row does not keep the reason");
    } finally {
      await page.unroute(/\/brief\/email$/, h);
      await ctx.request.put(`${BASE}/api/v1/mailboxes/${MB}/settings`, { data: { notify: before } });
    }
  });
  await check(theme, "Filed, Closed elsewhere lists a thread deleted in the mailbox, and it can be reopened here", async () => {
    const gone = { ...reply.rows[0], done: true, doneReason: "Deleted in your mailbox", doneAt: new Date().toISOString(), filedBy: null };
    const h = async (route) => { const res = await route.fetch(); const body = await res.json(); if (/lane=reply/.test(route.request().url())) body.rows = [gone, ...body.rows.filter((r) => r.threadId !== gone.threadId)]; await route.fulfill({ response: res, json: body }); };
    await page.route(/\/inbox\?lane=\w+&includeDone=1/, h);
    try {
      await go("/filed/elsewhere", 1400);
      const row = page.locator(`[data-thread="${gone.threadId}"]`);
      must(/You deleted this for good\./.test(await row.locator("[data-reason-line]").innerText()), "the reason is not shown");
      await row.hover();
      must(await row.locator("[data-bring-back]").count() === 1, "a thread deleted in the mailbox cannot be reopened in Remail");
    } finally { await page.unroute(/\/inbox\?lane=\w+&includeDone=1/, h); }
  });

  // ---- The palette's new commands ----------------------------------------------------------------------------
  await check(theme, "the palette: Pin, Move to a lane, Go to Filed, Unsubscribe, Check Remail's work", async () => {
    const pal = dialog("Command palette");
    const run = async (q) => { await press("Meta+k"); await pal.locator("input").fill(q); await sleep(350); await press("Enter"); await sleep(900); };
    const id = goals.rows[1].threadId;
    await selectRow("goals", id);
    await press("Meta+k"); await sleep(300);
    const all = await pal.innerText();
    for (const label of ["Pin this thread", "Move to a lane", "Go to Filed", "Check Remail's work"]) must(all.includes(label), `the palette has no "${label}"`);
    must(!/Unsubscribe from/.test(all), "Unsubscribe is offered on a person's thread");
    await esc();
    await run("pin this");
    must(/^Pinned/.test(await toastText()) && (await stateOf(id)).pinned, `Pin did not pin: "${await toastText()}"`);
    await selectRow("goals", id);
    await run("unpin");
    must(!(await stateOf(id)).pinned, "Unpin did not unpin");
    await run("move to a lane");
    const items = await page.locator('[role="menu"] [role="menuitem"]').allInnerTexts();
    must(items.length >= 4 && /VIPs/.test(items[0]), `Move to a lane opened ${JSON.stringify(items)}`);
    await esc();
    await run("go to filed");
    must(path().startsWith("/filed"), `Go to Filed went to ${path()}`);
    // Unsubscribe: offered on a newsletter that is open, and it asks first.
    const news = await openNewsletter();
    await go(`/thread/${news.threadId}`, 1300);
    await press("Meta+k"); await pal.locator("input").fill("unsubscribe"); await sleep(350);
    must((await pal.innerText()).includes(`Unsubscribe from ${news.from.name}`), "the palette does not offer Unsubscribe on a newsletter");
    await press("Enter"); await sleep(700);
    must(await page.locator('[data-unsubscribe="armed"]').isVisible(), "the palette's Unsubscribe did not ask first");
    await press("Escape"); await sleep(300);
    await run("check remail");
    must(path() === "/check", `Check Remail's work went to ${path()}`);
  });

  await go("/inbox/vip", 800);
  await key("W", "w", async (k) => {
    await press(k);
    const d = dialog("New message");
    must(await d.isVisible(), "Compose did not open");
    must(await d.getByRole("button", { name: /^Send/ }).count() === 1, "Compose has no Send");
    must(await d.getByRole("button", { name: "Save draft" }).count() === 1, "Compose has no Save draft");
    await esc();
  });
  await key("\\", "\\", async (k) => {
    const rail = () => page.getByText("Full calendar").count();
    const before = await rail();
    await press(k); await sleep(500);
    must((await rail()) !== before, "the Today rail did not toggle");
    await press(k); await sleep(500);
    must((await rail()) === before, "the Today rail did not come back");
  });

  for (const [k, to] of [["V", "/inbox/vip"], ["G", "/inbox/goals"], ["R", "/inbox/reply"], ["O", "/inbox/other"], ["S", "/inbox/screener"], ["F", "/filed"], ["B", "/brief"], ["C", "/calendar"], ["A", "/access"], [",", "/settings"], ["N", "/next"]]) {
    await key(`G ${k}`, k.toLowerCase(), async (kk) => { await go("/inbox/vip", 500); if (to === "/inbox/vip") await go("/inbox/goals", 500); await seq("g", kk); must(path().startsWith(to), `went to ${path()}`); });
  }
  // Next's own keys. The rest of Next (arming, sending, undo, the end) is ui/scripts/smoke-next.mjs.
  await go("/next", 1200);
  // The first card is the stuck hand-off, whose answer box takes focus on arrival; Esc gives the card its keys back.
  if (await page.evaluate(() => document.activeElement?.hasAttribute("data-next-answer"))) await esc();
  await key("1 to 9", "1", async () => {
    const labels = await page.locator("[data-next-options] [data-option]").allInnerTexts();
    const i = labels.findIndex((t) => /Snooze/.test(t));
    must(i >= 0, "no Snooze option on the first card");
    await press(String(i + 1));
    await sleep(300);
    must(await page.locator('[role="menu"]').count() > 0 || await page.getByText("Snooze until").count() > 0, "the digit did not pick its option");
    await esc();
  });
  await key("O", "o", async (k) => { await press(k); await sleep(600); must(path().startsWith("/thread/"), `O went to ${path()}`); await esc(); await sleep(600); must(path() === "/next", `Esc went to ${path()}`); });

  await go("/calendar", 1300);
  const tab = async () => (await page.locator('[role="tab"][aria-selected="true"]').first().innerText()).trim();
  const title = async () => (await page.locator('button[title="Jump to a date"]').innerText()).trim();
  await key("D", "d", async (k) => { await press(k); must(/^Day/.test(await tab()), `tab is ${await tab()}`); });
  await key("M", "m", async (k) => { await press(k); must(/^Month/.test(await tab()), `tab is ${await tab()}`); });
  await key("A", "a", async (k) => { await press(k); must(/^Agenda/.test(await tab()), `tab is ${await tab()}`); });
  await key("1 to 7", "3", async (k) => { await press(k); must(/^3 days/.test(await tab()), `tab is ${await tab()}`); await press("7"); must(/^Week/.test(await tab()), `tab is ${await tab()}`); });
  await press("m");
  const month0 = await title();
  await key("]", "]", async (k) => { await press(k); must((await title()) !== month0, "the calendar did not move forward"); });
  await key("[", "[", async (k) => { await press(k); must((await title()) === month0, "the calendar did not move back"); });
  await key("T", "t", async (k) => { await press("]"); await press(k); must((await title()) === month0, "Today did not come back"); });
  await press("7");
  await key("C", "c", async (k) => { await press(k); must(await dialog("New event").isVisible(), "New event did not open"); await esc(); });

  if (inviteThread) {
    await go(`/thread/${inviteThread}`, 1300);
    await key("Y", "y", async (k) => { const n = hits.rsvp; await press(k); must(hits.rsvp === n + 1, "RSVP yes was not called"); });
    await key("N", "n", async (k) => { const n = hits.rsvp; await press(k); must(hits.rsvp === n + 1, "RSVP no was not called"); });
    await key("M", "m", async (k) => { const n = hits.rsvp; await press(k); must(hits.rsvp === n + 1, "RSVP maybe was not called"); });
    await key("T", "t", async (k) => { await press(k); await sleep(400); must(await dialog("Propose a new time").isVisible(), "Propose a new time did not open"); await esc(); });
    await check(theme, "P pins on an invite, and no longer proposes a time", async () => {
      await press("p"); must(!(await dialog("Propose a new time").isVisible()), "P still opens Propose a new time");
      must((await api(`/mailboxes/${MB}/threads/${inviteThread}`)).state.pinned, "P did not pin the invite thread");
      await press("p"); await sleep(500);
      must(!(await api(`/mailboxes/${MB}/threads/${inviteThread}`)).state.pinned, "the second P did not unpin it");
    });
  }

  await go("/inbox/vip", 800);
  await key("⌘ K", "Meta+k", async (k) => {
    await press(k);
    const d = dialog("Command palette");
    must(await d.isVisible(), "the palette did not open");
    const text = await d.innerText();
    must(!/Snooze all receipts/.test(text), "the fake command is back");
    // What can be done with the thread the keyboard is on leads; the lane on screen is not offered as a place to go.
    const first = (await d.locator('[role="option"]').first().innerText()).trim();
    must(/^(Pin|Unpin) this thread/.test(first), `the first command is "${first}"`);
    must(!(await d.locator('[role="option"]').allInnerTexts()).some((t) => /^Go to VIPs/.test(t.trim())), "Go to VIPs is offered while VIPs is on screen");
    must((await d.locator('[role="option"]').allInnerTexts()).some((t) => /^Go to Settings/.test(t.trim())), "Go to Settings is missing");
    await esc();
  });
  const chat = () => page.locator('[aria-label="Inbox assistant"]');
  await key("⌘ J", "Meta+j", async (k) => { await press(k); await sleep(500); must(await chat().isVisible(), "the assistant did not open"); await press(k); await sleep(400); must(!(await chat().isVisible()), "the assistant did not close"); });
  await key("⌘ Shift J", "Meta+Shift+j", async (k) => {
    await press(k); await sleep(700);
    must(await chat().isVisible(), "the assistant did not open");
    must(await page.evaluate(() => !!document.activeElement?.closest('[aria-label="Inbox assistant"]') && /TEXTAREA|INPUT/.test(document.activeElement.tagName)), "the question box is not focused");
    await page.evaluate(() => document.activeElement?.blur()); await press("Meta+j");
  });
  await key("?", "Shift+?", async (k) => { await press(k); must(await dialog("Keyboard").isVisible(), "the sheet did not open"); });

  // The sheet itself: nothing on it that this test did not press, and it fits the window.
  await check(theme, "every key on the sheet is covered, and the sheet scrolls", async () => {
    const d = dialog("Keyboard");
    const combos = await d.evaluate((el) => [...el.querySelectorAll(".text-13")].map((row) => [...row.querySelectorAll("kbd")].map((k) => k.textContent.trim()).join(" ").replace(/ /g, " ")).filter(Boolean));
    const missing = combos.filter((c) => c !== "Drag" && !covered.has(c));
    must(combos.length >= 35, `only ${combos.length} keys on the sheet`);
    must(missing.length === 0, `not pressed by this test: ${missing.join(", ")}`);
    const fits = await d.evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight);
    must(fits, "the sheet is taller than the window");
    const text = await d.innerText();
    must(!/Reply later$|Screener|All inboxes/m.test(text) || me.mailboxes.filter((m) => m.source === "live").length >= 2, "old lane names or All inboxes on the sheet");
    await esc();
  });

  // ---- 09: Compose ---------------------------------------------------------------------------
  await check(theme, "Compose has Send as the primary and Save draft beside it", async () => {
    await go("/inbox/vip", 700); await press("w");
    const d = dialog("New message");
    const send = d.getByRole("button", { name: /^Send/ });
    must(await send.isDisabled(), "Send is enabled with nothing to send");
    must(!/Save to Drafts/.test(await d.innerText()), "the old Save to Drafts label is still there");
    await esc();
  });

  // ---- 01: the brief ---------------------------------------------------------------------------
  await check(theme, "brief shows a sorting, writing, early or populated state, never a false empty", async () => {
    await go("/brief", 600);
    await page.locator("[data-brief]").first().waitFor({ timeout: 8000 });
    await sleep(1500);
    const kinds = await page.locator("[data-brief]").evaluateAll((els) => els.map((e) => e.getAttribute("data-brief")));
    must(kinds.some((k) => ["sorting", "scheduled", "ready"].includes(k)), `state is ${kinds}`);
    const text = await page.locator("main").innerText();
    const vipsWaiting = vip.rows.length;
    must(!(vipsWaiting > 0 && /No VIP is waiting on you/.test(text)), `says "No VIP is waiting on you" beside ${vipsWaiting} VIP threads`);
    must(!/\b0\b\s*\n\s*(VIPs waiting|Replies owed)/.test(text), "zero tiles are back");
    must(await page.getByRole("button", { name: /^Refresh$/ }).count() === 0, "the old Refresh button is back");
  });

  // ---- 11, 12: a phone -------------------------------------------------------------------------
  await size(390, 844);
  const overflow = () => page.evaluate(() => {
    const out = [];
    const w = window.innerWidth;
    if (document.documentElement.scrollWidth > w + 1) out.push(`page is ${document.documentElement.scrollWidth}px wide`);
    for (const el of document.querySelectorAll("main, main *")) {
      const cs = getComputedStyle(el);
      if ((cs.overflowX === "auto" || cs.overflowX === "scroll") && el.scrollWidth > el.clientWidth + 1) out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} scrolls sideways by ${el.scrollWidth - el.clientWidth}px`);
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > w + 1 && cs.position !== "fixed" && !el.closest("[data-allow-overflow]")) {
        // Clipped by a hidden-overflow ancestor is fine; visible past the edge is not.
        let p = el.parentElement, clipped = false;
        while (p && p !== document.body) { const o = getComputedStyle(p).overflowX; if (o !== "visible" && p.getBoundingClientRect().right <= w + 1) { clipped = true; break; } p = p.parentElement; }
        if (!clipped) out.push(`${el.tagName.toLowerCase()} reaches ${Math.round(r.right)}px`);
      }
    }
    return out.slice(0, 3);
  });
  for (const [name, p] of [["inbox", "/inbox/goals"], ["thread", `/thread/${draftThread}`], ["brief", "/brief"], ["calendar", "/calendar"],
    ["filed", "/filed"], ["filed, done tab", "/filed/done"], ["filing settings", "/settings/filing"], ["writing settings", "/settings/writing"], ["general settings", "/settings/general"], ["a thread with an attachment", `/thread/${MB}:t43`], ["other lane", "/inbox/other"],
    ["accuracy settings", "/settings/accuracy"], ["the review", "/check"], ["filed, suggested tab", "/filed/suggested"], ["goals settings", "/settings/goals"], ["advanced settings", "/settings/advanced"]]) {
    await check(theme, `no sideways overflow at 390 on ${name}`, async () => {
      await go(p, 1300);
      const bad = await overflow();
      must(bad.length === 0, bad.join("; "));
    });
  }
  await check(theme, "no sideways overflow at 390 while Unsubscribe asks, and settings tabs are one picker", async () => {
    const news = await openNewsletter();
    must(news, "no open newsletter on the sample to ask about");
    await go(`/thread/${news.threadId}`, 1300);
    await page.locator('[data-unsubscribe="idle"]').click(); await sleep(400);
    must(await page.locator('[data-unsubscribe="armed"]').isVisible(), "the question did not show");
    const bad = await overflow();
    must(bad.length === 0, bad.join("; "));
    const hdr = await page.locator('section[aria-label="Thread"] header').evaluate((h) => h.scrollWidth <= h.clientWidth + 1);
    must(hdr, "the question overflows the header on a phone");
    await esc();
    await go("/settings/accuracy", 1000);
    must(await page.locator('nav[aria-label="Settings sections"] a').count() === 0 && await page.locator('[data-settings-picker] [role="combobox"]').count() === 1, "settings tabs are still a row of links on a phone");
  });
  await check(theme, "a phone has a labelled bottom bar and no icon rail", async () => {
    await go("/inbox/vip", 800);
    const bar = page.locator('nav[aria-label="Main"]');
    must(await bar.isVisible(), "no bottom bar");
    const labels = await bar.locator("button").allInnerTexts();
    must(labels.length === 5, `${labels.length} items in the bar`);
    must(await page.locator("aside").filter({ has: page.locator('nav[aria-label="Lanes"]') }).count() === 0, "the icon rail is still there");
    const h = await bar.evaluate((e) => e.getBoundingClientRect().height);
    must(h >= 56, `bar is ${h}px high`);
    await bar.locator("button").first().click(); await sleep(300);
    must(await page.locator('[role="dialog"][aria-label="Inbox"]').isVisible(), "Inbox did not open the lane sheet");
    await page.locator('[role="dialog"][aria-label="Inbox"] button', { hasText: "Goals" }).click(); await sleep(500);
    must(path() === "/inbox/goals", `the sheet went to ${path()}`);
  });
  await check(theme, "the assistant can be closed by touch on a phone", async () => {
    await page.locator('nav[aria-label="Main"] button', { hasText: "Ask" }).click(); await sleep(700);
    must(await chat().isVisible(), "Ask did not open the assistant");
    const close = chat().getByRole("button", { name: /^Close/ });
    const box = await close.boundingBox();
    must(box && box.width >= 40 && box.height >= 40 && box.x + box.width <= 390, `Close is ${box ? `${box.width}x${box.height} at ${box.x}` : "missing"}`);
    await close.click(); await sleep(400);
    must(!(await chat().isVisible()), "Close did not close it");
  });
  await check(theme, "the calendar opens on one day on a phone", async () => {
    await go("/calendar", 1300);
    must(await page.locator('[role="tablist"]').count() === 0, "view tabs are still shown on a phone");
    must(await page.locator('main [role="combobox"]').count() >= 1, "no view picker");
  });
  await size(1280, 800);

  // ---- copy: no internals on everyday screens ----------------------------------------------
  await check(theme, "no internal words on everyday screens", async () => {
    const bad = /\b(Jev|judged|judges|judgments?|validator|tool-less|ledger|reconcile|grant)\b|America\/|gmail\.[a-z-]+|\b[A-Z][a-z]+\/[A-Z][a-z]+_[A-Z]/;
    for (const p of ["/inbox/vip", "/inbox/goals", `/thread/${draftThread}`, "/brief", "/calendar", "/settings", "/settings/goals", "/settings/vips", "/settings/calendar", "/settings/writing", "/settings/filing", "/filed", "/filed/done", "/inbox/other", `/thread/${MB}:t43`, "/access", "/settings/accuracy", "/check", "/filed/suggested", "/filed/elsewhere", "/inbox/reply"]) {
      await go(p, 900);
      // Remail's own words only: what a sender wrote, and the draft answering it, are not the app's copy.
      const text = await page.evaluate(() => { const c = document.body.cloneNode(true); c.querySelectorAll("article, textarea").forEach((e) => e.remove()); return c.textContent; });
      const m = text.match(bad);
      must(!m, `${p} says "${m?.[0]}" near "${text.slice(Math.max(0, (m?.index ?? 0) - 30), (m?.index ?? 0) + 40).replace(/\s+/g, " ")}"`);
    }
  });

  // ---- The final review's P0 list: one check each ---------------------------------------------------
  const lanesNow = async () => Object.fromEntries(await Promise.all(["vip", "goals", "reply", "other", "screener"].map(async (l) => [l, (await lane(l)).rows])));
  await check(theme, "P0-1 the Money chip is rare, and never on a paid receipt or a signed notice", async () => {
    const rows = await lanesNow();
    let chips = 0;
    for (const l of Object.keys(rows)) {
      await go(`/inbox/${l}`, 900);
      const marked = await page.locator('[role="option"]:has([data-money])').evaluateAll((els) => els.map((e) => e.getAttribute("data-thread")));
      // Back from a hand-off, the row's chip is the hand-off's (docs/HANDOFF.md).
      const open = rows[l].filter((r) => r.moneyOpen && !r.handoff?.chip).map((r) => r.threadId);
      must(JSON.stringify([...marked].sort()) === JSON.stringify([...open].sort()), `${l}: the chip is on ${marked.map((m) => m.split(":").pop())}, money is open on ${open.map((m) => m.split(":").pop())}`);
      chips += marked.length;
      for (const r of rows[l].filter((x) => marked.includes(x.threadId))) must(!/^(Payment received|Your receipt|Completed:|Paid:|Signed:)/i.test(r.subject), `"${r.subject}" wears the Money chip`);
    }
    const total = Object.values(rows).flat().length;
    must(chips >= 1 && chips <= Math.max(6, Math.ceil(total / 6)), `${chips} of ${total} rows wear the Money chip`);
    const settled = rows.other.find((r) => r.money && !r.moneyOpen);
    if (settled) { await go(`/thread/${settled.threadId}`, 1200); must(await page.locator('section[aria-label="Thread"] [data-money]').count() === 0, "a settled thread's header still says Money"); }
  });
  await check(theme, "P0-3 simple HTML mail reads on the page's own colours, with no white box", async () => {
    // The first thread whose latest message has an HTML part and no design of its own.
    let found = null;
    for (const r of Object.values(await lanesNow()).flat()) {
      const h = await api(`/mailboxes/${MB}/threads/${r.threadId}/html`).catch(() => null);
      const html = h && Object.values(h.html ?? {}).find((x) => typeof x === "string" && /<[a-z][\s\S]*>/i.test(x) && !/bgcolor=|background(-color)?\s*:|<table/i.test(x));
      if (html) { found = r.threadId; break; }
    }
    must(found, "the sample has no simple HTML message");
    await go(`/thread/${found}`, 1600);
    const frame = page.locator('iframe[title="Email"][data-mail="simple"]').first();
    must(await frame.count() === 1, "the message is not shown as simple mail");
    const seen = await frame.evaluate((f) => {
      const lum = (c) => { const m = c.match(/[\d.]+/g)?.map(Number) ?? []; if (/^oklch/.test(c)) return m[0] > 1 ? m[0] / 100 : m[0]; if (/^color\(srgb/.test(c)) return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; return (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255; };
      const d = f.contentDocument; const cs = getComputedStyle(f);
      const alpha = (c) => /rgba?\(0, 0, 0, 0\)|transparent/.test(c);
      return { frameBg: alpha(cs.backgroundColor), border: cs.borderTopWidth, bodyBg: alpha(d.defaultView.getComputedStyle(d.body).backgroundColor) && alpha(d.defaultView.getComputedStyle(d.documentElement).backgroundColor), ink: lum(d.defaultView.getComputedStyle(d.body).color) };
    });
    must(seen.frameBg && seen.bodyBg && seen.border === "0px", `the frame is a box: ${JSON.stringify(seen)}`);
    must(theme === "dark" ? seen.ink > 0.6 : seen.ink < 0.4, `the text is ${seen.ink.toFixed(2)} bright on a ${theme} page`);
  });
  await check(theme, "P0-4 at 1280 the mail is read in a column of at least 560px, with and without the assistant", async () => {
    await go(`/thread/${draftThread}`, 1300);
    const width = () => page.locator("[data-reader-column]").evaluate((el) => { const cs = getComputedStyle(el); return Math.round(el.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)); });
    must(await width() >= 560, `the reading column is ${await width()}px`);
    must(await page.locator('aside[aria-label="Person"]').count() === 0, "the person rail takes room at 1280");
    await press("Meta+j"); await sleep(900);
    must(await width() >= 560, `with the assistant open the reading column is ${await width()}px`);
    await press("Meta+j"); await sleep(300);
  });
  await check(theme, "P0-5 Compose keeps what was typed through Esc and a click outside; only Discard empties it", async () => {
    const d = await compose();
    const typed = async () => [await d.locator('input[aria-label="Subject"]').inputValue(), await d.locator('textarea[aria-label="Message"]').inputValue()].join(" | ");
    const want = await typed();
    await esc(); await sleep(300);
    must(!(await d.isVisible()), "Esc did not hide Compose");
    await press("w"); await sleep(400);
    must(await d.isVisible() && await typed() === want, `after Esc the message is "${await typed()}"`);
    await page.mouse.click(8, 400); await sleep(400);
    must(!(await d.isVisible()), "a click outside did not hide Compose");
    await press("w"); await sleep(400);
    must(await typed() === want && await d.locator("[data-attendee], [data-chip]").count() >= 0, `after a click outside the message is "${await typed()}"`);
    must(/lena@initech\.example|Lena/.test(await d.innerText()), "the recipient was lost");
    const discard = d.locator("[data-compose-discard]");
    must((await discard.innerText()).trim() === "Discard", `the way out says "${await discard.innerText()}"`);
    // Discard acts at once and offers Undo (the toast, or Z), instead of asking first.
    await discard.click(); await sleep(400);
    must(!(await d.isVisible()), "Discard did not close Compose");
    must(/Message discarded/.test(await toastText()), `the toast says "${await toastText()}"`);
    await press("w"); await sleep(400);
    must(await typed() === " | ", `after Discard the message is "${await typed()}"`);
    await esc();
  });
  await check(theme, "P0-6 typing board in search selects mail, in the order it is drawn, and Enter opens it", async () => {
    await go("/inbox/vip", 800); await press("Meta+k");
    const d = dialog("Command palette");
    await page.keyboard.type("board", { delay: 30 }); await sleep(1100);
    const opts = await d.locator('[role="option"]').evaluateAll((els) => els.map((e) => ({ text: e.innerText.replace(/\s+/g, " ").trim(), on: e.getAttribute("aria-selected") === "true" })));
    must(opts.length > 0 && opts[0].on, `the selected row is not the first one drawn: ${JSON.stringify(opts.slice(0, 3))}`);
    must(/^Board deck/.test(opts[0].text), `the first row is "${opts[0].text}"`);
    must(!opts.some((o) => /Keyboard shortcuts/.test(o.text)), "Keyboard shortcuts matches board");
    const groups = await d.locator(".label-caps").allInnerTexts();
    must(/threads/i.test(groups[0] ?? ""), `the first group is "${groups[0]}"`);
    await press("ArrowUp");
    must((await d.locator('[role="option"][aria-selected="true"]').count()) === 1 && /^Board deck/.test((await d.locator('[role="option"][aria-selected="true"]').innerText()).trim()), "Up from the first row left the list");
    await press("Enter"); await sleep(800);
    must(path().startsWith("/thread/"), `Enter went to ${path()}`);
  });
  await check(theme, "P0-8 Filed and Settings promise the same thing, word for word, and it is what the engine does", async () => {
    const src = fs.readFileSync(new URL("../../packages/core/src/api-types.ts", import.meta.url), "utf8");
    const sentence = JSON.parse(src.match(/export const NEVER_FILED = ("(?:[^"\\]|\\.)*");/)[1]);
    // The screens show the promise as a short list (NEVER_FILED_ITEMS, then NEVER_FILED_VIP), closed until asked for.
    const items = [...src.match(/export const NEVER_FILED_ITEMS: readonly string\[\] = \[([\s\S]*?)\];/)[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
    const vip = JSON.parse(src.match(/export const NEVER_FILED_VIP = ("(?:[^"\\]|\\.)*");/)[1]);
    must(items.length >= 8, `read ${items.length} lines from api-types.ts`);
    const shown = async (scope) => ({
      lines: (await page.locator(`${scope} [data-never-filed] li`).allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()),
      vip: (await page.locator(`${scope} [data-never-filed-vip]`).innerText()).replace(/\s+/g, " ").trim(),
    });
    await go("/settings/filing", 1000);
    must((await page.locator("[data-never-filed]").count()) === 0, "Settings, Filing shows the list before it is asked for");
    must(!(await page.locator("main").innerText()).includes(sentence.slice(0, 60)), "Settings, Filing still prints the long sentence");
    await page.locator("main [data-never-filed-toggle]").click(); await sleep(300);
    const inSettings = await shown("main");
    must(JSON.stringify(inSettings.lines) === JSON.stringify(items) && inSettings.vip === vip, `Settings, Filing lists ${JSON.stringify(inSettings.lines).slice(0, 120)}`);
    await page.locator("main [data-never-filed-toggle]").click(); await sleep(200);
    must((await page.locator("[data-never-filed]").count()) === 0, "the list in Settings does not close again");
    // The offer card on Filed shows in Suggest mode once you have agreed often enough: served.
    const rows = (await lane("other")).rows.slice(0, 2).map((r) => ({ ...r, autoFile: "Automated mail, not about money" }));
    const routes = [
      [/\/api\/v1\/mailboxes\/[^/]+\/settings$/, async (route) => { if (route.request().method() !== "GET") return route.fallback(); const res = await route.fetch(); await route.fulfill({ response: res, json: { ...(await res.json()), autoFile: "suggest" } }); }],
      [/\/filing\/suggestions$/, (route) => route.fulfill(asJson(200, { mode: "suggest", rows }))],
    ];
    for (const [re, h] of routes) await page.route(re, h);
    try {
      await page.evaluate(() => localStorage.setItem("remail.filing.tally", JSON.stringify({ agreed: 46, kept: 2, since: new Date(Date.now() - 8 * 864e5).toISOString() })));
      await go("/filed/suggested", 1300);
      // The card says where to read the promise; opened, it is the same list as Settings, line for line.
      must((await page.locator("[data-filing-offer] [data-never-filed]").count()) === 0, "Filed shows the list before it is asked for");
      await page.locator("[data-filing-offer] [data-never-filed-toggle]").click(); await sleep(300);
      const inFiled = await shown("[data-filing-offer]");
      must(JSON.stringify(inFiled) === JSON.stringify(inSettings), `Filed lists ${JSON.stringify(inFiled.lines).slice(0, 120)}`);
    } finally {
      for (const [re, h] of routes) await page.unroute(re, h);
      await page.evaluate(() => localStorage.removeItem("remail.filing.tally"));
    }
    // A VIP's closing thanks can be filed, so nothing may promise otherwise.
    for (const p of ["/filed/filed", "/settings/filing"]) { await go(p, 900); must(!/VIPs are never filed|and VIPs are never/i.test(await page.locator("main").innerText()), `${p} promises that VIP mail is never filed`); }
    must(/mail from a VIP has no extra guard/.test(sentence), "the sentence does not say how VIP mail is treated");
  });
  await check(theme, "P0-9 Access: what is missing leads, and Sign in again goes to the sign-in", async () => {
    const lacks = async (route) => {
      const res = await route.fetch(); const body = await res.json();
      body.grant.scopesFrom = "grant";
      body.grant.scopes = body.grant.scopes.map((s) => (["gmail.send-email", "gmail.get-attachment"].includes(s.action) ? { ...s, granted: false } : s));
      await route.fulfill({ response: res, json: body });
    };
    const setUp = async (route) => { const res = await route.fetch(); const body = await res.json(); await route.fulfill({ response: res, json: { ...body, connect: { ...(body.connect ?? {}), configured: true } } }); };
    let hit = null;
    const authorize = (route) => { hit = route.request().url(); return route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>sign-in reached</body></html>" }); };
    await page.route(/\/api\/v1\/mailboxes\/[^/]+\/access$/, lacks);
    try {
      // On the sample no sign-in is set up: the button is there, off, and a line says what to do.
      await go("/access", 1400);
      const btn = page.locator("[data-sign-in-again]").first();
      must(await btn.count() === 1 && (await btn.innerText()).trim() === "Sign in again", "no Sign in again on Access");
      if (!(me.connect?.configured)) must(await btn.isDisabled() && (await page.locator("[data-missing-access]").innerText()).trim().length > 10, "with no sign-in set up the button does not say why it is off");
      must(!/The AI has no way to send/.test(await page.locator("main").innerText()), "the send line still argues with its own heading");
      // With sign-in set up, the press goes to the authorize path.
      await page.route(/\/api\/v1\/me$/, setUp);
      await page.route(/\/api\/one\/authorize/, authorize);
      const popup = ctx.waitForEvent("page", { timeout: 4000 }).catch(() => null);
      await go("/access", 1400);
      must(!(await btn.isDisabled()), "Sign in again is off although sign-in is set up");
      await btn.click(); await sleep(1500);
      const opened = await popup;
      must(hit && /\/api\/one\/authorize/.test(hit), `Sign in again went to ${hit ?? "nowhere"}`);
      if (opened) await opened.close().catch(() => {});
    } finally {
      await page.unroute(/\/api\/v1\/mailboxes\/[^/]+\/access$/, lacks);
      await page.unroute(/\/api\/v1\/me$/, setUp).catch(() => {});
      await page.unroute(/\/api\/one\/authorize/, authorize).catch(() => {});
    }
    await go("/inbox/vip", 800);
  });
  await check(theme, "P0-10 Why it's here speaks plainly: no thresholds, no Borderline, and the open panel starts with the closed sentence", async () => {
    const all = Object.values(await lanesNow()).flat();
    const unsure = all.find((r) => r.check && /Borderline/.test(r.checkReason ?? "")) ?? all.find((r) => r.check);
    for (const id of [unsure?.threadId, draftThread].filter(Boolean)) {
      await go(`/thread/${id}`, 1300);
      const closed = (await page.locator('[data-why="sentence"]').innerText()).trim();
      await page.locator('button[aria-expanded="false"]:has-text("Why it\'s here")').click(); await sleep(400);
      const card = page.locator('button[aria-expanded="true"]:has-text("Why it\'s here") + div');
      const text = (await card.innerText()).replace(/\s+/g, " ");
      must(!/Borderline|close to the|\d+% line|under the \d+%|at \d+%/.test(text), `the panel says "${text.match(/Borderline[^.]*|[^.]*close to the[^.]*|[^.]*\d+% line[^.]*|[^.]*at \d+%[^.]*/)?.[0]}"`);
      must(text.startsWith(closed.replace(/\s+/g, " ")), `open, the panel starts "${text.slice(0, 70)}", closed it said "${closed}"`);
    }
    if (unsure) {
      await go(`/inbox/${unsure.lane}`, 900);
      const title = await page.locator(`[data-thread="${unsure.threadId}"] [title^="Remail"]`).first().getAttribute("title").catch(() => null);
      must(unsure.lane === "screener" || (title && !/\d+%|Borderline/.test(title)), `the Check flag's tooltip says "${title}"`);
    }
  });
  // ---- The last polish pass: Why agrees with itself, Compose comes back where typing stopped -----------
  await check(theme, "Why never says two opposite things: not about Check, not about a signed or paid thread, not about a closed one", async () => {
    const all = Object.values(await lanesNow()).flat();
    const openWhy = async (id) => {
      await go(`/thread/${id}`, 1300);
      const closed = (await page.locator('[data-why="sentence"]').innerText()).replace(/\s+/g, " ").trim();
      await page.locator('button[aria-expanded="false"]:has-text("Why it\'s here")').click(); await sleep(400);
      const text = (await page.locator('button[aria-expanded="true"]:has-text("Why it\'s here") + div').innerText()).replace(/\s+/g, " ");
      return { closed, text };
    };
    // 1. Marked Check: the panel does not claim to be sure, and does not state as fact the thing Check doubts.
    const checked = all.filter((r) => r.check && !r.manualLane && r.screen !== "quarantine");
    must(checked.length > 0, "the sample has no thread marked Check");
    for (const r of [checked.find((x) => /needs a reply at/.test(x.checkReason ?? "")), checked.find((x) => /^Borderline: "/.test(x.checkReason ?? "")), checked[0]].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i)) {
      const { closed, text } = await openWhy(r.threadId);
      must((await page.locator('[data-why="sure"]').count()) === 0 && !/Remail is \d+% sure/.test(text), `${r.subject}: the panel says it is sure above a Check line`);
      if (/was not sure this needs a reply/.test(text)) must(!/It needs a reply from you\.|Nothing here needs you\./.test(`${closed} ${text}`) && !/ and it needs a reply from you\.?$/.test(closed), `${r.subject}: "${closed}" beside "Remail was not sure this needs a reply."`);
      const goal = text.match(/was not sure this moves (.+?)\./)?.[1];
      // The Check line itself names the goal, so it is taken out before looking for the flat claim.
      if (goal) must(!`${closed} ${text.replace(/Remail was not sure this moves .+?\./, "")}`.toLowerCase().includes(`this moves ${goal.toLowerCase()}`), `${r.subject}: says it moves ${goal} and that Remail was not sure it does`);
    }
    // A thread not marked Check still says how sure Remail is.
    const plain = all.find((r) => !r.check && !r.manualLane && !r.money && !r.pinned && r.lane !== "screener");
    if (plain) { const { text } = await openWhy(plain.threadId); must(/Remail is \d+% sure\./.test(text), `${plain.subject}: the panel no longer says how sure Remail is`); }
    // 2. Money that is settled (a signed notice, a paid receipt): nothing is owed, so Why does not say it asks for a signature.
    const settled = all.find((r) => r.money && !r.moneyOpen && !r.done && !r.fileHold && !r.manualLane);
    must(settled, "the sample has no settled money thread in a lane");
    const s1 = await openWhy(settled.threadId);
    must(/^Nothing is owed here\./.test(s1.closed) && !/asks for a signature|This is about money/.test(`${s1.closed} ${s1.text}`), `${settled.subject}: why says "${s1.closed}"`);
    must(/stays until you press Done/.test(s1.closed), `${settled.subject}: why does not say it stays ("${s1.closed}")`);
    // Money still open keeps the guard sentence.
    const owed = all.find((r) => r.moneyOpen && !r.fileHold && !r.manualLane && !(r.check && /money or a signature at/.test(r.checkReason ?? "")));
    if (owed) { const o = await openWhy(owed.threadId); must(/Remail never files money, signatures or legal deadlines/.test(o.closed), `${owed.subject}: why says "${o.closed}"`); }
    // 3. A closed thread is not "waiting for Done" and owes no reply.
    const filed = (await api(`/mailboxes/${MB}/filed`)).rows ?? [];
    const closedRow = filed.find((r) => r.money) ?? filed[0];
    if (closedRow) {
      const c = await openWhy(closedRow.threadId);
      must(!/until you press Done|It needs a reply from you|It may need a reply/.test(`${c.closed} ${c.text}`), `${closedRow.subject} is closed and why says "${c.closed}"`);
    }
  });
  await check(theme, "Compose reopens with the caret in the first empty field, never on a recipient's remove button, and the phone sheet has a Close that keeps the text", async () => {
    const d = await compose();
    const active = () => page.evaluate(() => { const a = document.activeElement; return `${a?.tagName.toLowerCase() ?? ""}[${a?.getAttribute("aria-label") ?? ""}]`; });
    const body = d.locator('textarea[aria-label="Message"]');
    const hasLena = async () => /lena@initech\.example|Lena/.test(await d.innerText());
    try {
      // Everything filled: back in the message, after the last word.
      await esc(); await sleep(300); await press("w"); await sleep(450);
      must(await active() === "textarea[Message]", `with every field filled, focus is on ${await active()}`);
      await page.keyboard.type(" More."); await page.keyboard.press("Enter"); await sleep(200);
      must((await body.inputValue()).startsWith("Hi Lena, a short note from the smoke test. More.") && await hasLena(), `typing after reopening gave "${await body.inputValue()}", recipient kept: ${await hasLena()}`);
      // No subject: the subject is the first empty field.
      await d.locator('input[aria-label="Subject"]').fill(""); await sleep(150);
      await page.mouse.click(8, 400); await sleep(400); await press("w"); await sleep(450);
      must(await active() === "input[Subject]", `with an empty subject, focus is on ${await active()}`);
      await page.keyboard.type("Checking in"); await page.keyboard.press("Enter"); await sleep(200);
      must(await hasLena() && await d.locator('input[aria-label="Subject"]').inputValue() === "Checking in", "typing after reopening did not go to the subject, or the recipient was lost");
      // On a wide window the scrim and Esc close it: no Close button is drawn.
      must(!(await d.locator("[data-dialog-close]").isVisible()), "the sheet's Close shows on a wide window");
      // A phone: the sheet fills the screen, so Close is the way out that keeps the text.
      await esc(); await size(390, 844); await press("w"); await sleep(450);
      const close = d.locator("[data-dialog-close]");
      must(await close.isVisible(), "the phone sheet has no Close");
      must(await active() !== "button[Close]" && !/^button\[Remove /.test(await active()), `on a phone focus opens on ${await active()}`);
      const box = await close.boundingBox();
      must(box && box.width >= 36 && box.height >= 36, `Close is ${Math.round(box?.width ?? 0)} by ${Math.round(box?.height ?? 0)}px`);
      await close.click(); await sleep(400);
      must(!(await d.isVisible()), "Close did not hide Compose");
      await press("w"); await sleep(450);
      must(await hasLena() && (await body.inputValue()).includes("a short note from the smoke test") && await d.locator('input[aria-label="Subject"]').inputValue() === "Checking in", "Close on a phone lost the message");
    } finally {
      await size(1280, 800);
      if (!(await d.isVisible())) { await press("w"); await sleep(400); }
      const discard = d.locator("[data-compose-discard]");
      if (await discard.count()) { await discard.click(); await sleep(400); }
      if (await d.isVisible()) await esc();
    }
    // Nothing typed: a new message starts in To.
    await press("w"); await sleep(450);
    must(await active() === "input[To]", `an empty message opens with focus on ${await active()}`);
    await esc();
  });
  await check(theme, "the calendar week opens on the working day, five reloads in a row", async () => {
    const tops = [];
    for (let i = 0; i < 5; i++) {
      if (i === 0) await page.goto(`${BASE}/calendar`); else await page.reload();
      await page.waitForSelector("[data-event]", { timeout: 15000 });
      await sleep(i % 2 ? 300 : 1000);
      tops.push(await page.evaluate(() => { const b = document.querySelector("[data-event]"); let el = b?.parentElement; while (el && getComputedStyle(el).overflowY !== "auto") el = el.parentElement; return el ? Math.round(el.scrollTop) : -1; }));
    }
    must(tops.every((t) => t > 200), `the week opened at scroll positions ${tops.join(", ")}`);
  });

  // ---- How mail bodies render (EmailBody.tsx) ---------------------------------------------
  // The sample's one HTML mail (t38) is answered here with markup the test writes, through page.route, so the
  // real reader renders each case. Nothing is stored.
  {
    const tid = `${MB}:t38`;
    const thread = await api(`/mailboxes/${MB}/threads/${encodeURIComponent(tid)}`);
    const msgId = thread.messages?.[thread.messages.length - 1]?.id;
    const showMail = async (html) => {
      await page.unroute(/\/threads\/[^/]+\/html$/).catch(() => {});
      await page.route(/\/threads\/[^/]+\/html$/, (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ html: { [msgId]: html } }) }));
      await go(`/thread/${encodeURIComponent(tid)}`, 1800);
      return page.locator('iframe[title="Email"]').last();
    };
    const tableLetter = `<html><body style="background:#ffffff"><table width="100%" style="background-color:transparent"><tr><td style="padding:24px 32px;background:#fff"><table width="600" bgcolor="#FFFFFF"><tr><td style="font-family:Arial,sans-serif;font-size:14px;line-height:22px;color:#000000;background:transparent"><p>Hi Dana,</p><p>Here are the notes from Tuesday.</p><p>Priya</p></td></tr></table></td></tr></table></body></html>`;
    await check(theme, "a plain letter wrapped in tables with blank backgrounds reads as simple mail, on the page, in the page's ink", async () => {
      must(msgId, "no message on t38");
      const frame = await showMail(tableLetter);
      must((await frame.getAttribute("data-mail")) === "simple", `data-mail is ${await frame.getAttribute("data-mail")}`);
      const r = await frame.evaluate((el) => {
        const d = el.contentDocument, w = el.contentWindow;
        const td = d.querySelector("td");
        return { frameBg: getComputedStyle(el).backgroundColor, pad: td ? w.getComputedStyle(td).paddingTop : "none", ink: w.getComputedStyle(d.querySelector("p")).color, page: getComputedStyle(el.parentElement).color };
      });
      must(/rgba\(0, 0, 0, 0\)|transparent/.test(r.frameBg), `the frame has a background: ${r.frameBg}`);
      must(r.pad === "0px", `a wrapper cell still pads the letter: ${r.pad}`);
      must(r.ink === r.page, `the letter's ink ${r.ink} is not the page's ${r.page}`);
    });
    await check(theme, "the frame's body font starts with the app's own face", async () => {
      const app = await page.evaluate(() => { const s = document.createElement("span"); s.className = "font-sans"; document.body.appendChild(s); const f = getComputedStyle(s).fontFamily; s.remove(); return f.split(",")[0].trim(); });
      const frame = page.locator('iframe[title="Email"]').last();
      const fam = await frame.evaluate((el) => el.contentWindow.getComputedStyle(el.contentDocument.body).fontFamily);
      must(fam.startsWith(app), `frame body font "${fam}" does not start with the app's "${app}"`);
      const src = await frame.evaluate((el) => el.contentDocument.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content")?.match(/font-src ([^;]*)/)?.[1] ?? "");
      must(src !== "" && !src.split(" ").some((s) => /^https?:\/\/[^/]+\/?$/.test(s)), `font-src allows a whole origin: ${src}`);
    });
    await check(theme, "columns and a coloured button stay a letter on the page", async () => {
      const frame = await showMail(`<table width="100%"><tr><td style="background:#1d4ed8;color:#fff;padding:12px"><a href="https://acme.example/r">View</a></td></tr><tr><td style="padding:8px">Standing desk</td><td align="right">$12.00</td></tr></table>`);
      must((await frame.getAttribute("data-mail")) === "simple", `data-mail is ${await frame.getAttribute("data-mail")}`);
      const btn = await frame.evaluate((el) => { const td = el.contentDocument.querySelector("td"); const cs = el.contentWindow.getComputedStyle(td); return { bg: cs.backgroundColor, pad: cs.paddingLeft }; });
      must(btn.bg === "rgb(29, 78, 216)" && btn.pad === "12px", `the button lost its colour or padding: ${JSON.stringify(btn)}`);
    });
    await check(theme, "a coloured body or a painted layout table is designed, and the colour fills the frame", async () => {
      let frame = await showMail(`<html><body style="background:#0b1f3a;margin:0"><table width="100%"><tr><td style="color:#fff;padding:32px">Big news this week. We shipped three things you asked for, and here is how each one works.</td></tr></table></body></html>`);
      must((await frame.getAttribute("data-mail")) === "designed", `coloured body: data-mail is ${await frame.getAttribute("data-mail")}`);
      const htmlBg = await frame.evaluate((el) => el.contentWindow.getComputedStyle(el.contentDocument.documentElement).backgroundColor);
      must(htmlBg === "rgb(11, 31, 58)", `the frame around a painted body is ${htmlBg}`);
      frame = await showMail(`<table width="100%" bgcolor="#ffe8cc"><tr><td style="padding:24px;color:#222">This week at Acme: three launches, one hire and a new office. Read on for the details of each one.</td></tr></table>`);
      must((await frame.getAttribute("data-mail")) === "designed", `painted layout table: data-mail is ${await frame.getAttribute("data-mail")}`);
    });
    await check(theme, "an Outlook reply quoting a calendar invite reads as a letter, its card and buttons keep their padding", async () => {
      const invite = `<html><head><style>.x_primary-button{background-color:#1a73e8!important}</style></head><body><div style="font-family:Calibri;color:#000000">Sounds good, see you Thursday.</div><hr><div id="divRplyFwdMsg"><b>From:</b> Google Calendar<br><b>Subject:</b> Invitation: Board sync</div><table width="100%" style="border:1px solid #dadce0;border-radius:8px"><tr><td style="padding:16px 24px"><h2 style="color:#3c4043">Board sync</h2><p style="color:#3c4043">Thursday 10:00am to 11:00am</p></td></tr><tr><td style="padding:0 24px 16px"><table><tr><td style="color:#3c4043">Reply for dana@acme.com</td><td data-x="yes" style="border:1px solid #dadce0;border-radius:4px;padding:6px 12px"><a href="https://cal.example/yes" style="color:#3c4043">Yes</a></td><td style="border:1px solid #dadce0;padding:6px 12px"><a href="https://cal.example/no">No</a></td><td style="border:1px solid #dadce0;padding:6px 12px"><a href="https://cal.example/maybe">Maybe</a></td></tr></table></td></tr></table></body></html>`;
      const frame = await showMail(invite);
      must((await frame.getAttribute("data-mail")) === "simple", `data-mail is ${await frame.getAttribute("data-mail")}`);
      const r = await frame.evaluate((el) => {
        const d = el.contentDocument, w = el.contentWindow;
        const card = d.querySelector("table td"); const yes = d.querySelector('td[data-x="yes"]');
        return { card: w.getComputedStyle(card).paddingLeft, yes: w.getComputedStyle(yes).paddingLeft, yesLines: Math.round(yes.getBoundingClientRect().height / parseFloat(w.getComputedStyle(yes).lineHeight || "20")), frameBg: getComputedStyle(el).backgroundColor, overflow: d.documentElement.scrollWidth > el.clientWidth + 2 };
      });
      must(r.card === "24px" && r.yes === "12px", `padding lost: card ${r.card}, button ${r.yes}`);
      must(/rgba\(0, 0, 0, 0\)|transparent/.test(r.frameBg), `the letter sits on a slab: ${r.frameBg}`);
      must(!r.overflow, "the quoted invite runs past the reader");
    });
    await check(theme, "remote pictures load through the app's image route, never from the sender; a broken one shows no glyph", async () => {
      const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
      const sender = [];
      const routed = [];
      await page.route(/^https?:\/\/pictures\.acme\.example\//, (route) => { sender.push(route.request().url()); return route.fulfill({ contentType: "image/png", body: PNG }); });
      await page.route(/\/api\/v1\/mailboxes\/[^/]+\/messages\/[^/]+\/images\/\d+$/, (route) => {
        const n = Number(route.request().url().split("/").pop());
        routed.push(n);
        return n === 1 ? route.fulfill({ status: 404, body: "" }) : route.fulfill({ contentType: "image/png", body: PNG });
      });
      try {
        const frame = await showMail(`<p>Thanks, see the plan below.</p><p>Priya</p><img src="https://pictures.acme.example/sig.png" width="160" height="48" srcset="https://pictures.acme.example/sig@2x.png 2x" alt="Priya"><img src="https://pictures.acme.example/gone.png" alt="gone"><img src="https://pictures.acme.example/o.gif" width="1" height="1"><div style="background-image:url('https://pictures.acme.example/bg.png')">.</div>`);
        await page.waitForTimeout(800);
        const r = await frame.evaluate((el) => {
          const d = el.contentDocument;
          const imgs = Array.from(d.images).map((i) => ({ src: i.getAttribute("src"), srcset: i.getAttribute("srcset"), w: i.naturalWidth, shown: el.contentWindow.getComputedStyle(i).display !== "none", quiet: i.hasAttribute("data-quiet") || i.hasAttribute("data-blocked") }));
          const csp = d.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? "";
          return { imgs, imgSrc: csp.match(/img-src ([^;]*)/)?.[1] ?? "", origin: location.origin };
        });
        const base = `${r.origin}/api/v1/mailboxes/${encodeURIComponent(MB)}/messages/`;
        must(r.imgs[0]?.src?.startsWith(base) && r.imgs[0].src.endsWith("/images/0"), `the picture is not on the route: ${r.imgs[0]?.src}`);
        must(r.imgs[0].w > 0 && r.imgs[0].shown, `the routed picture did not render: ${JSON.stringify(r.imgs[0])}`);
        must(!r.imgs.some((i) => i.srcset), "a srcset survived");
        must(!r.imgs[1].shown || r.imgs[1].quiet, `the broken picture still shows: ${JSON.stringify(r.imgs[1])}`);
        must(r.imgs[2]?.src?.startsWith("data:image/gif"), `the tracking pixel was not blanked: ${r.imgs[2]?.src}`);
        must(!routed.includes(2), "the tracking pixel was requested from the route");
        must(routed.includes(0) && routed.includes(3), `the route was asked for ${routed.join(",")}, expected 0 and the background 3`);
        must(sender.length === 0, `the browser contacted the sender: ${sender.join(" ")}`);
        const parts = r.imgSrc.trim().split(/\s+/);
        must(!parts.some((p) => /^(https?:|\*|'self')$/.test(p) || /^https?:\/\/[^/]+\/?$/.test(p)), `img-src allows more than the route: ${r.imgSrc}`);
        must(parts[0] === `${base}${encodeURIComponent(msgId)}/images/` && parts.slice(1).join(" ") === "data: cid:", `img-src is ${r.imgSrc}`);
      } finally {
        await page.unroute(/^https?:\/\/pictures\.acme\.example\//).catch(() => {});
        await page.unroute(/\/api\/v1\/mailboxes\/[^/]+\/messages\/[^/]+\/images\/\d+$/).catch(() => {});
      }
    });
    await page.unroute(/\/threads\/[^/]+\/html$/).catch(() => {});
  }

  await ctx.close();
}

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (failures.length) { console.log(failures.join("\n")); process.exit(1); }

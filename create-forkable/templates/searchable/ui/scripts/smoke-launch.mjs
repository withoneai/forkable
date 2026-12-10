#!/usr/bin/env node
// Launch UI smoke (audit B): the paths a first-time person hits off the happy path.
// Runs against a real server on its own port and home (never 5680/52289):
//   SMOKE_URL=http://localhost:5784 node scripts/smoke-launch.mjs
// Each check runs in light and dark; SMOKE_SHOTS=dir also saves 1280, 1536 and 390 shots.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { watchRealHome } from "../../packages/core/src/real-home-guard.mjs";
// fails the run loudly if it touched the real ~/.search; sets SEARCHABLE_SMOKE=1 for every child
watchRealHome("smoke-launch.mjs");

const base = process.env.SMOKE_URL;
if (!base) { console.error("Set SMOKE_URL to a Searchable UI on its own port (not 5680)."); process.exit(2); }
if (/:(5680|52289)(\/|$)/.test(base) && process.env.SEARCHABLE_LIVE_OK !== "1") { console.error(`Refusing ${base}: the owner's running copy.`); process.exit(2); }
const SHOTS = process.env.SMOKE_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const mod = process.platform === "darwin" ? "Meta" : "Control";
const browser = await chromium.launch({ headless: !process.env.SMOKE_HEADED });
let failed = 0, n = 0;
const RAW = /(Internal Server Error|Failed to fetch|Load failed|TypeError|invalid_auth|token_revoked|conversations\.history|ECONNREFUSED|\bat \w+ \()/;

async function ctx(scheme) {
  const c = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: scheme });
  const page = await c.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  return { c, page, errors };
}
async function sample(page) {
  await page.goto(base + "/start", { waitUntil: "networkidle" });
  await page.getByTestId("try-sample").click();
  await page.waitForURL((u) => !u.pathname.startsWith("/start"), { timeout: 30000 });
  await page.waitForLoadState("networkidle");
}
async function shots(page, name, scheme) {
  if (!SHOTS) return;
  const was = page.viewportSize();
  // a phone check shoots only its own size: resizing would close its open menu or sheet
  if (was && was.width < 640) { await page.screenshot({ path: `${SHOTS}/${name}-${scheme}-${was.width}.png` }); return; }
  for (const [w, h] of [[1280, 860], [1536, 960], [390, 844]]) {
    await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(250);
    await page.screenshot({ path: `${SHOTS}/${name}-${scheme}-${w}.png` });
  }
  await page.setViewportSize(was ?? { width: 1280, height: 860 });
}
async function step(name, fn) {
  n++; const t0 = Date.now();
  try { await fn(); console.log(`  ok  ${String(n).padStart(2)} ${name} (${Date.now() - t0} ms)`); }
  catch (e) { failed++; console.log(`  FAIL ${String(n).padStart(2)} ${name}: ${String(e?.message ?? e).split("\n")[0]}`); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const noRaw = async (page) => { const t = await page.innerText("body"); const m = t.match(RAW); expect(!m, `raw error text on screen: "${m?.[0]}"`); };

export const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check("B-01 a cancelled sign-in says so on the start screen", async ({ page }, scheme) => {
  await page.goto(base + "/?one_connect=error&one_connect_error=declined", { waitUntil: "networkidle" });
  await page.waitForURL((u) => u.pathname === "/start");
  const note = page.getByTestId("signin-note");
  await note.waitFor({ timeout: 5000 });
  expect(/did not finish/.test(await note.innerText()), "no 'did not finish' line");
  await shots(page, "b01-signin-cancelled", scheme);
});
check("B-01 a failed sign-in says so, and only once", async ({ page }) => {
  await page.goto(base + "/start?one_connect=error&one_connect_error=failed", { waitUntil: "networkidle" });
  await page.getByTestId("signin-note").waitFor({ timeout: 5000 });
  await page.reload({ waitUntil: "networkidle" });
  expect(!(await page.getByTestId("signin-note").count()), "note came back after a reload");
});
check("B-02 server down on load: a plain screen, never a lone logo", async ({ page, c }, scheme) => {
  await c.route("**/api/**", (r) => r.abort("connectionrefused"));
  await page.goto(base + "/", { waitUntil: "domcontentloaded" });
  await page.getByTestId("server-down").waitFor({ timeout: 12000 });
  await noRaw(page);
  await shots(page, "b02-server-down", scheme);
  await c.unroute("**/api/**");
  await page.getByRole("button", { name: "Check again" }).click();
  await page.waitForURL((u) => u.pathname === "/start", { timeout: 10000 });
});
check("B-02/B-38 server stops mid-session: banner, plain words, no stale preview", async ({ page, c }, scheme) => {
  await sample(page);
  await page.goto(base + "/?q=globex", { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=results] [role=option]");
  await c.route("**/api/**", (r) => r.abort("connectionrefused"));
  const box = page.getByTestId("search-box");
  await box.fill("priya"); await box.press("Enter");
  await page.getByTestId("offline-banner").waitFor({ timeout: 10000 });
  await noRaw(page);
  expect(/Can't reach Searchable/.test(await page.getByTestId("indexing-chip").innerText()), "footer still says healthy");
  expect(!(await page.locator("[data-testid=preview]").count()), "preview of the old search still shown");
  await shots(page, "b02-offline-midsession", scheme);
  await c.unroute("**/api/**");
  await page.getByTestId("offline-banner").waitFor({ state: "detached", timeout: 10000 });
});
// A provider's raw text on a source (what Slack really sends back) never reaches the screen.
const RAW_SLACK = { code: "upstream_error", message: "Slack returned invalid_auth (token_revoked) on conversations.history", at: new Date().toISOString() };
async function breakSlack(c) {
  await c.route(/\/api\/(v1\/)?sources(\/[^/?]+)?(\?.*)?$/, async (route) => {
    const r = await route.fetch(); const j = await r.json();
    const fix = (s) => s.platform === "slack" ? { ...s, health: { ...s.health, status: "auth_needed", lastError: RAW_SLACK } } : s;
    await route.fulfill({ response: r, json: j.sources ? { ...j, sources: j.sources.map(fix) } : fix(j) });
  });
}
check("B-03/B-06 a source that needs sign-in: plain words, Details folded, one button", async ({ page, c }, scheme) => {
  await sample(page);
  await breakSlack(c);
  const id = await page.evaluate(async () => (await fetch("/api/v1/sources").then((r) => r.json())).sources.find((s) => s.platform === "slack")?.id);
  expect(id, "no Slack source in the sample");
  await page.goto(base + "/sources/" + id, { waitUntil: "networkidle" });
  const box = page.getByTestId("source-problem");
  await box.waitFor({ timeout: 5000 });
  expect(/needs you to sign in again/.test(await box.innerText()), "not the plain sign-in line");
  await noRaw(page);
  expect(!(await page.getByTestId("source-problem").locator('a[href="/setup/connect"]').count()), "links a person to the owner setup screen");
  await shots(page, "b03-source-needs-signin", scheme);
});
check("B-03 every toast and load error is plain: a failed save", async ({ page, c }) => {
  await sample(page);
  await page.goto(base + "/settings/search", { waitUntil: "networkidle" });
  await c.route("**/api/**", (r) => r.request().method() === "GET" ? r.continue() : r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "TypeError: Cannot read properties of undefined (reading 'value')" } }) }));
  await page.getByRole("switch").first().click();
  const t = page.locator('[role=alert]').filter({ hasText: "Did not save" });
  await t.waitFor({ timeout: 5000 });
  await noRaw(page);
  await page.waitForTimeout(5500);
  expect(await t.count(), "the error toast vanished on its own");
});

check("B-04 opening the assistant puts the cursor in its box; typing never fires shortcuts", async ({ page }) => {
  await sample(page);
  await page.goto(base + "/?q=globex", { waitUntil: "networkidle" });
  await page.locator("body").click({ position: { x: 700, y: 600 } });
  const before = await page.locator('[aria-label="Saved searches"], nav >> text=Saved searches').count();
  await page.keyboard.press(`${mod}+j`);
  await page.waitForTimeout(400);
  const tag = await page.evaluate(() => document.activeElement?.tagName);
  expect(tag === "TEXTAREA", `focus is on ${tag}, not the assistant box`);
  await page.keyboard.type("who is the champion on globex");
  const after = await page.locator('[aria-label="Saved searches"], nav >> text=Saved searches').count();
  expect(after === before, "typing in the assistant saved a search");
});
check("B-14 after the better order lands, the first row is the one highlighted", async ({ page }) => {
  await sample(page);
  await page.goto(base + "/?q=globex%20renewal", { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=results] [role=option]");
  await page.waitForTimeout(3000);
  const i = await page.$$eval("[data-testid=results] [role=option]", (els) => els.findIndex((e) => e.getAttribute("aria-selected") === "true"));
  expect(i === 0, `highlighted row is #${i + 1}`);
});

check("Onboarding: sample bar, Getting started ticks as she goes, Coming up on home", async ({ page }, scheme) => {
  await sample(page);
  await page.getByTestId("sample-bar").waitFor({ timeout: 5000 });
  const gs = page.getByTestId("getting-started");
  await gs.waitFor({ timeout: 5000 });
  await page.getByTestId("coming-up").waitFor({ timeout: 8000 });
  await shots(page, "onb-home", scheme);
  await page.goto(base + "/?q=globex", { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=results] [role=option]");
  await page.goto(base + "/?q=priya", { waitUntil: "networkidle" });
  const href = await page.locator('a[href^="/people/"]').first().getAttribute("href");
  await page.goto(base + href, { waitUntil: "networkidle" });
  await page.goto(base + "/", { waitUntil: "networkidle" });
  await gs.waitFor();
  for (const st of ["cross", "person"]) expect(await gs.locator(`[data-step=${st}][data-done="1"]`).count(), `step ${st} not ticked`);
  await page.goto(base + "/settings/general", { waitUntil: "networkidle" });
  expect(/Getting started 2 of 5/.test(await page.getByTestId("getting-started-pill").innerText()), "sidebar pill does not say 2 of 5 away from home");
});
check("B-16 right after sign-in she lands in the app and sees her tools getting ready, then the first index", async ({ page, c }, scheme) => {
  await sample(page);
  await c.route("**/api/v1/me", async (route) => { const r = await route.fetch(); const j = await r.json(); await route.fulfill({ response: r, json: { ...j, user: { ...j.user, isSample: false, name: "Dana Real" } } }); });
  let n = 0;
  await c.route(/\/api\/v1\/sources(\?.*)?$/, async (route) => { const r = await route.fetch(); const j = await r.json(); n++; await route.fulfill({ response: r, json: n <= 2 ? { ...j, sources: [], settingUp: true } : { ...j, settingUp: false } }); });
  await page.goto(base + "/?one_connect=success", { waitUntil: "domcontentloaded" });
  await page.getByTestId("setting-up").waitFor({ timeout: 5000 });
  expect(!(await page.getByTestId("nothing-shared").count()), "says nothing is shared while the tools are being set up");
  expect(!/up to date/.test(await page.getByTestId("indexing-chip").innerText()), "the footer says all up to date with nothing in yet");
  await shots(page, "b16-setting-up", scheme);
  await page.getByTestId("setting-up").waitFor({ state: "detached", timeout: 8000 });
  expect(!(await page.getByTestId("nothing-shared").count()), "nothing-shared after the tools arrived");
});

check("B-05 a real person with nothing shared: says sign-in worked, offers One, never the sample", async ({ page, c }, scheme) => {
  await sample(page);
  await c.route("**/api/v1/me", async (route) => { const r = await route.fetch(); const j = await r.json(); await route.fulfill({ response: r, json: { ...j, user: { ...j.user, isSample: false, name: "Dana Real" } } }); });
  await c.route(/\/api\/v1\/sources(\?.*)?$/, async (route) => { const r = await route.fetch(); const j = await r.json(); await route.fulfill({ response: r, json: { ...j, sources: [] } }); });
  await page.goto(base + "/", { waitUntil: "networkidle" });
  await page.getByTestId("nothing-shared").waitFor({ timeout: 5000 });
  expect(!(await page.getByRole("button", { name: /sample/i }).count()), "a sample button is offered to a real person");
  expect(!(await page.getByTestId("sample-bar").count()), "the sample bar shows for a real person");
  await shots(page, "b05-nothing-shared", scheme);
});

check("B-24/B-25/B-16 setup: three steps, one story about where secrets go, the dashboard path folded", async ({ page }, scheme) => {
  await page.goto(base + "/setup/connect", { waitUntil: "networkidle" });
  // on Searchable's own Connect app (the default) sign-in already works and the own-app steps are folded
  if (await page.getByTestId("own-app").count()) {
    const card = await page.getByTestId("default-card").innerText();
    expect(/Searchable's app \(default\)/.test(card), "the default card does not say which app signs people in");
    expect(/One plan/.test(card), "the default card does not say whose One plan it counts against");
    await shots(page, "b24-setup-default", scheme);
    await page.getByTestId("own-app").locator("summary").first().click();
  }
  await page.getByTestId("setup-steps").waitFor({ timeout: 5000 });
  const lead = await page.getByTestId("setup-lead").innerText();
  const keychain = /Keychain/.test(lead);
  expect(!(keychain && /file on this computer/.test(lead)), "lead names both stores");
  expect(!(await page.getByText("ONE_CLIENT_SECRET").isVisible().catch(() => false)), "env names shown before the manual path is opened");
  await page.getByTestId("setup-manual").locator("summary").click();
  await page.getByTestId("setup-form").waitFor({ timeout: 3000 });
  const store = await page.getByTestId("setup-storage").innerText();
  expect(keychain === /Keychain/.test(store), "the lead and the save line disagree about where secrets go");
  await shots(page, "b24-setup", scheme);
});

check("B-40 nothing found: offers fewer words, says tools not sources", async ({ page }) => {
  await sample(page);
  await page.goto(base + "/?q=" + encodeURIComponent("zzqxv flurbonics"), { waitUntil: "networkidle" });
  const e = page.getByTestId("empty"); await e.waitFor({ timeout: 8000 });
  const t = await e.innerText();
  expect(/Search only/.test(t), "no fewer-words button");
  expect(/tools/.test(t) && !/sources\./.test(t), "still counts sources");
});
check("B-39/B-23/B-41 Access and Settings say what it does, not how", async ({ page }) => {
  await sample(page);
  await page.goto(base + "/access", { waitUntil: "networkidle" });
  await page.getByTestId("actions").waitFor();
  expect(!(await page.getByTestId("actions").getByText("Allowed", { exact: true }).count()), "Allowed on every row");
  expect(!(await page.getByTestId("read-actions").getByText(/Delete/).count()), "the delete demo sits in the read list");
  await page.goto(base + "/settings/search", { waitUntil: "networkidle" });
  expect(!/top 30|three words or more/.test(await page.innerText("body")), "mechanism copy in Settings, Search");
  await page.goto(base + "/settings/database", { waitUntil: "networkidle" });
  expect(!/Nothing leaves it/.test(await page.innerText("body")), "claims nothing leaves this computer");
});

check("B-34/B-35 the sidebar folds its sources to one line; a tool with parts opens its group with the total", async ({ page }, scheme) => {
  await sample(page);
  await page.goto(base + "/", { waitUntil: "networkidle" });
  const nav = page.getByRole("navigation", { name: "Saved searches and sources" });
  const before = await nav.locator('a[href^="/sources/"], a[href^="/settings/integrations?platform="]').count();
  expect(before <= 3, `${before} source links showing while folded`);
  const greenDots = await nav.locator('[data-status="healthy"]').count();
  expect(greenDots === 0, "green dots on healthy tools");
  await page.getByTestId("sidebar-sources").click();
  const attio = nav.locator('a[href="/settings/integrations?platform=attio"]');
  await attio.waitFor({ timeout: 3000 });
  await attio.click();
  await page.locator('[data-testid="source-row-attio"][data-flash="1"], [data-testid="platform-group-attio"][data-flash="1"]').first().waitFor({ timeout: 5000 });
  await shots(page, "b34-sidebar", scheme);
});

check("Critic 13/15/16/24: type column says the type, priority is one chip, a question opens without a preview, healthy rows stay quiet", async ({ page }, scheme) => {
  await sample(page);
  await page.goto(base + "/?q=" + encodeURIComponent("SSO for Globex rollout"), { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=results] [role=option]");
  expect(!(await page.locator("[data-testid=results] .font-mono", { hasText: /^ACME-\d+$/ }).count()), "an issue key in the type column");
  await page.goto(base + "/?q=" + encodeURIComponent("where are we with globex?"), { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=results] [role=option]");
  await page.waitForTimeout(800);
  expect(!(await page.locator("[data-testid=preview]").count()), "a question opened with the preview");
  await shots(page, "c16-question", scheme);
  await page.locator("[data-testid=results] [role=option]").first().click();
  const cls = page.getByTestId("classification");
  if (await cls.count()) expect(!/marked automatically|important|routine/.test(await cls.innerText()), "the priority line still reads as two ratings");
  await page.goto(base + "/settings/integrations", { waitUntil: "networkidle" });
  const ups = await page.getByText("Up to date", { exact: true }).count();
  expect(ups === 0, `${ups} rows still say Up to date`);
});

check("N9/B-12/N14/N15: no bare +N, row glyphs have words, the answer keeps one focus, no fake AI choice in the sample", async ({ page }) => {
  await sample(page);
  await page.goto(base + "/?q=globex", { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=results] [role=option]");
  const bare = await page.$$eval("[data-testid=results] span", (els) => els.filter((e) => /^\+\d+$/.test(e.textContent.trim()) && !e.closest("[data-testid=time-cell]")).map((e) => e.parentElement?.textContent?.slice(0, 40)));
  expect(!bare.some((t) => !/Dana|Priya|,/.test(t ?? "")), `a bare +N pill: ${bare.join(" | ")}`);
  const unnamed = await page.$$eval("[data-testid=results] svg", (els) => els.filter((e) => !e.closest("[aria-hidden=true]") && e.getAttribute("aria-hidden") !== "true" && !e.getAttribute("aria-label") && !e.querySelector("title") && !e.closest("[title]") && !e.closest("button")).length);
  expect(unnamed === 0, `${unnamed} row icons with no words`);
  await page.goto(base + "/?q=" + encodeURIComponent("where are we with globex?"), { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=results] [role=option]");
  expect(!(await page.getByTestId("entity-strip").count()), "a card under the answer instead of one line");
  await page.goto(base + "/settings/search", { waitUntil: "networkidle" });
  await page.getByTestId("meaning-sample").waitFor({ timeout: 5000 });
});
check("N13 a touch screen shows no key hints", async (x, scheme) => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme, hasTouch: true, isMobile: true });
  const page = await c.newPage();
  try {
    await sample(page);
    await page.goto(base + "/?q=globex", { waitUntil: "networkidle" });
    const shown = await page.$$eval("kbd, [data-key-hint]", (els) => els.filter((e) => e.getBoundingClientRect().width > 0).length);
    expect(shown === 0, `${shown} key hints visible on a phone`);
  } finally { await c.close(); }
});

check("Item 4: no percent sure anywhere, one clock in her locale, guessed dates say so, consolidated wording names her tools", async ({ page }, scheme) => {
  await sample(page);
  for (const u of ["/review", "/?q=contract%20review", "/?q=globex"]) {
    await page.goto(base + u, { waitUntil: "networkidle" }); await page.waitForTimeout(800);
    expect(!/\d+% sure/.test(await page.innerText("body")), `"% sure" on ${u}`);
  }
  await page.locator("[data-testid=results] [role=option]").first().click(); await page.waitForTimeout(800);
  const titles = await page.$$eval("[title]", (els) => els.map((e) => e.getAttribute("title")).filter((t) => /\b\d{1,2}:\d{2}\b/.test(t)));
  const fmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).resolvedOptions().hourCycle;
  const twelve = fmt === "h12" || fmt === "h11";
  const wrong = titles.filter((t) => twelve ? /\b([01]\d|2[0-3]):\d{2}\b(?! ?[AP]M)/.test(t) && !/AM|PM/.test(t) : false);
  expect(!wrong.length, `24-hour times in a 12-hour locale: ${wrong.slice(0, 2).join(" | ")}`);
  const guessed = await page.evaluate(async () => (await (await fetch("/api/v1/search?q=a&limit=200")).json()).results.filter((r) => r.when?.guessed).length);
  if (guessed) { await page.goto(base + "/?q=a", { waitUntil: "networkidle" }); expect(/first seen/.test(await page.innerText("main")), "a guessed date reads like a real one"); }
  await shots(page, "item4", scheme);
});

check("Critic 3: the duplicate panel names the other tool, the expanded row never overlaps, one sidebar highlight on Agents", async ({ page }) => {
  await sample(page);
  await page.goto(base + "/?q=globex%20renewal", { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=results] [role=option]");
  const ex = page.locator("[data-testid=result-row] button[aria-expanded]").first();
  if (await ex.count()) {
    await ex.click(); await page.waitForTimeout(300);
    const clash = await page.$$eval("[data-testid=thing-members] a", (as) => as.some((a) => {
      // what is painted: each text box clipped by any ancestor that hides overflow
      const vis = (el) => { let r = el.getBoundingClientRect(); let L = r.left, R = r.right; for (let p = el.parentElement; p && p !== a.parentElement; p = p.parentElement) { if (getComputedStyle(p).overflow !== "visible") { const q = p.getBoundingClientRect(); L = Math.max(L, q.left); R = Math.min(R, q.right); } } return { L, R, T: r.top, B: r.bottom }; };
      const kids = [...a.querySelectorAll("span")].filter((x) => x.children.length === 0 && x.textContent.trim() && x.getBoundingClientRect().width > 0);
      return kids.some((k, i) => kids.slice(i + 1).some((o) => { if (k.contains(o) || o.contains(k)) return false; const r1 = vis(k), r2 = vis(o); return r1.R - r1.L > 1 && r2.R - r2.L > 1 && r1.L < r2.R - 1 && r2.L < r1.R - 1 && r1.T < r2.B - 1 && r2.T < r1.B - 1; }));
    }));
    expect(!clash, "text overlaps in the expanded row");
    await page.locator("[data-testid=result-row]").first().click({ position: { x: 300, y: 12 } });
    const kept = page.getByTestId("kept-in");
    if (await kept.count()) expect(!/times in/i.test(await kept.innerText()) || !(await page.$$eval("[data-testid=kept-in] img", (i) => new Set(i.map((x) => x.getAttribute("src"))).size > 1)), "the heading says N times in one tool over two tools");
  }
  await page.goto(base + "/settings/agents", { waitUntil: "networkidle" });
  const lit = await page.$$eval('aside a[aria-current="page"]', (as) => as.length);
  expect(lit <= 1, `${lit} sidebar entries lit on the Agents screen`);
});

// ---- small screens (B-20): a phone at 390 by 844, touch, no keyboard
async function phone(browserCtx, scheme) {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme, hasTouch: true, isMobile: true });
  const page = await c.newPage();
  page.on("pageerror", (e) => browserCtx.errors.push(String(e)));
  await sample(page);
  return { c, page };
}
async function personHref(page) {
  return page.evaluate(async () => { const r = await fetch("/api/v1/search?q=priya%20shah").then((x) => x.json()); const e = (r.entities ?? []).find((x) => x.type === "person"); return e ? `/people/${e.id}` : null; });
}
check("Critic 2: phone rows keep their titles, Sources names show at 390, one date control, no milliseconds, Coming up stays out of Recent", async (x, scheme) => {
  const { c, page } = await phone(x, scheme);
  try {
    await page.goto(base + "/?q=globex%20renewal", { waitUntil: "networkidle" });
    await page.waitForSelector("[data-testid=results] [role=option]");
    // a title is squeezed when it is cut off in under 110px; a short name shown in full is fine
    // (an aged sample puts "edited Sep 24" beside "Priya Shah", and the name still fits)
    const narrow = await page.$$eval("[data-testid=results] [role=option] .text-13.text-foreground", (els) => els.slice(0, 8).filter((e) => e.getBoundingClientRect().width < 110 && e.scrollWidth > e.clientWidth + 1).length);
    expect(narrow === 0, `${narrow} row titles cut off under 110px wide`);
    await page.goto(base + "/settings/integrations", { waitUntil: "networkidle" });
    const names = await page.$$eval("[data-testid^=source-row-] .font-medium", (els) => els.filter((e) => e.getBoundingClientRect().width > 30).length);
    expect(names >= 5, `only ${names} source names visible at 390`);
    await shots(page, "n4-sources-phone", scheme);
  } finally { await c.close(); }
  const { page: p2 } = x;
  await sample(p2);
  await p2.evaluate(() => fetch("/api/v1/recent-searches", { method: "DELETE" }));
  await p2.goto(base + "/", { waitUntil: "networkidle" });
  await p2.getByTestId("coming-up").waitFor({ timeout: 8000 });
  await p2.goto(base + "/?q=globex", { waitUntil: "networkidle" });
  await p2.waitForSelector("[data-testid=results] [role=option]");
  expect(!(await p2.getByRole("button", { name: /^Date/ }).count()), "a second Date control beside the time chip");
  expect(!/\d+ ms/.test(await p2.innerText("main")), "milliseconds on screen");
  const recent = await p2.evaluate(async () => (await fetch("/api/v1/recent-searches").then((r) => r.json()).catch(() => null)));
  const list = recent?.recent ?? recent?.items ?? recent ?? [];
  expect(!JSON.stringify(list).includes("is:upcoming"), "Coming up was saved to Recent");
});

check("B-20a on a phone the list comes first; a tapped row opens a full-width sheet, Back returns", async (x, scheme) => {
  const { c, page } = await phone(x, scheme);
  try {
    await page.goto(base + "/?q=globex", { waitUntil: "networkidle" });
    await page.waitForSelector("[data-testid=results] [role=option]");
    await page.waitForTimeout(600);
    expect(!(await page.locator("[data-testid=preview]").count()), "a preview shows before any tap");
    await page.locator("[data-testid=results] [role=option]").nth(1).tap();
    const sheet = page.locator("[data-testid=preview][data-sheet]");
    await sheet.waitFor({ timeout: 5000 });
    const box = await sheet.boundingBox();
    expect(box && Math.round(box.x) === 0 && Math.round(box.width) === 390, `sheet is ${box?.x},${box?.width}, not full width`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, "horizontal scroll with the sheet open");
    expect(!(await page.locator("[data-testid=preview-keys]").count()), "keyboard hints shown on a phone");
    expect(await page.getByTestId("sheet-back").isVisible(), "no Back button");
    await shots(page, "b20a-sheet", scheme);
    await page.getByTestId("sheet-back").tap();
    await page.locator("[data-testid=preview]").waitFor({ state: "detached", timeout: 3000 });
    expect(await page.locator("[data-testid=results] [role=option]").first().isVisible(), "the list did not come back");
  } finally { await c.close(); }
});
check("B-20b a question on a phone shows the answer first, never under a preview", async (x, scheme) => {
  const { c, page } = await phone(x, scheme);
  try {
    await page.goto(base + "/?q=" + encodeURIComponent("where are we with globex?"), { waitUntil: "networkidle" });
    const a = page.getByTestId("answer-strip");
    await a.waitFor({ timeout: 15000 });
    expect(await a.isVisible(), "answer strip hidden");
    expect(!(await page.locator("[data-testid=preview]").count()), "a preview covers the answer");
    const ab = await a.boundingBox(); const first = await page.locator("[data-testid=results] [role=option]").first().boundingBox();
    expect(ab && first && ab.y < first.y, "the answer is not above the results");
    await shots(page, "b20b-question", scheme);
  } finally { await c.close(); }
});
check("B-20c the person page stacks at 390: one email a line, a full-width button, titles not cut short", async (x, scheme) => {
  const { c, page } = await phone(x, scheme);
  try {
    const href = await personHref(page);
    expect(href, "no person in the sample search");
    await page.goto(base + href, { waitUntil: "networkidle" });
    await page.getByTestId("entity-header").waitFor();
    expect(await page.getByTestId("entity-header").evaluate((el) => getComputedStyle(el).flexDirection) === "column", "header does not stack");
    const btn = await page.getByTestId("entity-search").boundingBox();
    expect(btn && btn.width >= 330, `button is ${btn?.width}px wide`);
    const tops = await page.locator("[data-testid=entity-emails] > span").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    expect(tops.length < 2 || new Set(tops).size === tops.length, "two emails on one line");
    const cut = await page.locator("[data-testid=timeline-row] a").evaluateAll((els) => els.filter((a) => { const t = a.querySelector(".line-clamp-2"); return t && t.getBoundingClientRect().width < 150; }).length);
    expect(cut === 0, `${cut} timeline titles squeezed under 150px`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, "person page scrolls sideways");
    await shots(page, "b20c-person", scheme);
  } finally { await c.close(); }
});
check("B-20d no page scrolls sideways at 390", async (x, scheme) => {
  const { c, page } = await phone(x, scheme);
  try {
    const href = await personHref(page);
    for (const u of ["/", "/?q=globex", href, "/settings/general", "/settings/integrations", "/access", "/settings/agents"]) {
      await page.goto(base + u, { waitUntil: "networkidle" }); await page.waitForTimeout(300);
      const w = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector("main")?.scrollWidth ?? 0, ...[...document.querySelectorAll("main .overflow-y-auto")].map((e) => e.scrollWidth)));
      expect(w <= 390, `${u} is ${w}px wide`);
    }
  } finally { await c.close(); }
});
check("B-20e under 640px a top bar and menu replace the logo rail; the box offers Ask, not a key", async (x, scheme) => {
  const { c, page } = await phone(x, scheme);
  try {
    await page.goto(base + "/", { waitUntil: "networkidle" });
    expect(!(await page.getByTestId("sidebar-slot").count()), "the icon rail still shows");
    await page.getByTestId("ask-button").waitFor();
    expect(!/Enter/.test(await page.getByTestId("tip").innerText()), "the tip still says to press Enter");
    await page.getByTestId("menu-button").tap();
    const side = page.getByTestId("sidebar-overlay");
    await side.waitFor();
    expect(/Settings/.test(await side.innerText()) && /Access/.test(await side.innerText()), "sidebar without names");
    await shots(page, "b20e-menu", scheme);
    await side.getByText("Settings", { exact: true }).tap();
    await page.waitForURL((u) => u.pathname.startsWith("/settings"));
    await side.waitFor({ state: "detached", timeout: 3000 });
  } finally { await c.close(); }
});

check("B-21 the first Tab stop skips to the results; the box has focus on load", async ({ page }, scheme) => {
  await sample(page);
  await page.goto(base + "/", { waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.activeElement?.closest("[data-testid=search-box]") != null || document.activeElement?.tagName === "INPUT"), "the search box does not have focus on /");
  await page.goto(base + "/?q=globex", { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=results] [role=option]");
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press("Tab");
  const skip = page.getByTestId("skip-link");
  expect(await skip.evaluate((el) => el === document.activeElement), "the skip link is not the first Tab stop");
  expect(/Skip to results/.test(await skip.innerText()), "the skip link does not say Skip to results");
  await shots(page, "b21-skip", scheme);
  await page.keyboard.press("Enter");
  expect(await page.evaluate(() => !!document.activeElement?.closest("main")), "focus did not move into main");
  await page.goto(base + "/settings/general", { waitUntil: "networkidle" });
  await page.keyboard.press("Tab");
  expect(/Skip to main content/.test(await skip.innerText()), "settings: no Skip to main content");
  await page.keyboard.press("Enter");
  expect(await page.evaluate(() => document.activeElement?.id === "main"), "focus is not on main");
});

check("B-22 reduced motion: loops stop, the start demo and the home tip hold still", async (x, scheme) => {
  const c = await browser.newContext({ viewport: { width: 1536, height: 960 }, colorScheme: scheme, reducedMotion: "reduce" });
  const page = await c.newPage();
  page.on("pageerror", (e) => x.errors.push(String(e)));
  try {
    await page.clock.install();
    await page.goto(base + "/start", { waitUntil: "networkidle" });
    const row = () => page.locator("[data-demo-row=on]").innerText();
    const before = await row();
    await page.clock.fastForward(9000);
    expect(await row() === before, "the start demo moved on");
    const iter = await page.evaluate(() => { const d = document.createElement("div"); d.className = "pulse-dot"; document.body.append(d); const v = getComputedStyle(d).animationIterationCount; d.remove(); return v; });
    expect(iter === "1", `a looping dot still loops (${iter})`);
    await page.getByTestId("try-sample").click();
    await page.waitForURL((u) => !u.pathname.startsWith("/start"), { timeout: 30000 });
    await page.goto(base + "/", { waitUntil: "networkidle" });
    const tip = await page.getByTestId("tip").innerText();
    await page.clock.fastForward(17000);
    expect(await page.getByTestId("tip").innerText() === tip, "the home tip rotated");
    await shots(page, "b22-reduced", scheme);
  } finally { await c.close(); }
});

check("Select: the list and its search field name the highlighted option; keys still work", async ({ page }, scheme) => {
  await sample(page);
  await page.goto(base + "/settings/search", { waitUntil: "networkidle" });
  for (const trigger of await page.locator("button[role=combobox]").all()) {
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    const menu = page.locator("[data-select-menu]");
    await menu.waitFor();
    const list = menu.locator("[role=listbox]");
    const listId = await list.getAttribute("id");
    expect(listId && (await trigger.getAttribute("aria-controls")) === listId, "trigger has no aria-controls to the list");
    expect(await list.getAttribute("aria-label"), "listbox has no name");
    const field = menu.locator("input");
    const owner = (await field.count()) ? field : list;
    if (await field.count()) expect(await field.getAttribute("aria-label") && (await field.getAttribute("aria-controls")) === listId, "search field unnamed or not tied to the list");
    const n = await menu.locator("[role=option]:not([disabled])").count();
    if (n > 1) await page.keyboard.press("ArrowDown");
    const act = await owner.getAttribute("aria-activedescendant");
    expect(act, "no aria-activedescendant");
    const hi = menu.locator(`[id="${act}"]`);
    expect(await hi.count() === 1 && /bg-muted/.test(await hi.getAttribute("class") ?? ""), "activedescendant is not the highlighted option");
    if (scheme === "light") await shots(page, "select-a11y", scheme);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    expect(await trigger.evaluate((el) => el === document.activeElement), "Escape did not give focus back");
  }
});

check("B-42 the smallest avatar's initials sit on the ladder's floor, never under 9px", async ({ page }, scheme) => {
  await sample(page);
  await page.goto(base + "/?q=globex", { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=results] [role=option]");
  const sizes = await page.locator("[data-avatar=xs]").evaluateAll((els) => els.map((e) => parseFloat(getComputedStyle(e).fontSize)));
  expect(sizes.length > 0, "no small avatar on the globex results");
  expect(sizes.every((px) => px >= 9), `small avatar text at ${Math.min(...sizes)}px`);
  if (scheme === "light") await shots(page, "b42-avatar", scheme);
});

check("B-43 Cmd+K Recent searches never lists a search that found nothing", async ({ page }, scheme) => {
  await sample(page);
  // a nonsense word can still land a match by meaning; try a few until one finds nothing
  let none = null;
  for (const w of ["qqqzzx", "xqzzvk", "kvvqzj", "zzqqxj"]) {
    const t = `${w}${scheme[0]}`;
    await page.goto(base + "/?q=" + t, { waitUntil: "networkidle" });
    await page.waitForSelector("[data-testid=results][data-loading='0']", { timeout: 15000 });
    await page.waitForTimeout(300);
    const rec = await page.evaluate(async () => fetch("/api/v1/recent-searches").then((r) => r.json()));
    if (rec.some((r) => r.query === t && r.resultCount === 0)) { none = t; break; }
  }
  expect(none, "no zero-result search recorded, nothing to test");
  await page.goto(base + "/?q=globex", { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=results] [role=option]");
  await page.waitForTimeout(500);
  await page.keyboard.press(`${mod}+k`);
  const pal = page.getByTestId("palette");
  await pal.waitFor();
  const labels = await pal.locator("[role=option]").allInnerTexts();
  expect(labels.some((t) => /globex/.test(t)), "the globex search is not in Recent");
  expect(!labels.some((t) => t.includes(none)), "a zero-result search is listed");
  await shots(page, "b43-palette", scheme);
});

for (const scheme of ["light", "dark"]) {
  console.log(`\n${scheme}`);
  for (const [name, fn] of checks.filter(([nm]) => !process.env.SMOKE_ONLY || new RegExp(process.env.SMOKE_ONLY).test(nm))) {
    const x = await ctx(scheme);
    await step(`${name} [${scheme}]`, () => fn(x, scheme));
    if (x.errors.length) { failed++; console.log(`  FAIL page errors: ${x.errors.slice(0, 2).join(" | ")}`); }
    await x.c.close();
  }
}
await browser.close();
console.log(`\n${n - failed} of ${n} passed`);
process.exit(failed ? 1 : 0);

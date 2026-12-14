// End to end through the real UI: draft a hunt, run it, watch it fill in, open a company, find people.
// Needs the server and UI running. node scripts/e2e.mjs [outDir]
import { chromium } from "playwright";
const out = process.argv[2] ?? "/tmp/scout-e2e";
const base = process.env.SCOUT_URL ?? "http://localhost:5690";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: process.env.THEME ?? "light" });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const shot = async (n) => { await page.screenshot({ path: `${out}/${n}.png` }); console.log("shot", n); };
const t0 = Date.now();
const log = (m) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s] ${m}`);

await page.goto(`${base}/app/hunts/new`, { waitUntil: "networkidle" });
await page.getByText("Series A to C software companies", { exact: false }).first().click();
await page.getByRole("button", { name: /Draft the hunt/ }).click();
log("drafting");
await page.getByRole("button", { name: "Find companies" }).waitFor({ timeout: 90000 });
log("draft ready");
await page.getByRole("button", { name: "10", exact: true }).click();
await shot("1-draft");
await page.getByRole("button", { name: "Find companies" }).click();
await page.waitForURL(/\/app\/companies/);
log("run started");
await page.waitForTimeout(4000); await shot("2-planning");
let sawLoading = false;
for (let i = 0; i < 120; i++) {
  await page.waitForTimeout(3000);
  const strip = await page.locator(".runstrip").count();
  const loading = await page.locator(".sk").count();
  if (loading && !sawLoading) { sawLoading = true; await shot("3-reading-live"); log("rows filling in"); }
  if (!strip && i > 2) break;
}
log("run finished");
await page.waitForTimeout(1500); await shot("4-companies-done");
const rows = await page.locator(".tr.row").count();
log(`passed rows: ${rows}`);
if (rows) {
  await page.locator(".tr.row").first().click();
  await page.locator(".panel").waitFor();
  await page.waitForTimeout(1200); await shot("5-company-panel");
  await page.keyboard.press("Escape");
}
const fp = page.getByRole("button", { name: /^Find people/ });
if (await fp.count()) {
  await fp.first().click();
  log("finding people");
  await page.waitForTimeout(3000); await shot("6-finding-people");
  for (let i = 0; i < 100; i++) { await page.waitForTimeout(3000); if (!(await page.locator(".runstrip").count())) break; }
  log("people done");
}
await page.goto(`${base}/app/people`, { waitUntil: "networkidle" }); await page.waitForTimeout(1500); await shot("7-people");
await page.goto(`${base}/app/review`, { waitUntil: "networkidle" }); await page.waitForTimeout(1000); await shot("8-review");
await page.goto(`${base}/app/activity`, { waitUntil: "networkidle" }); await page.waitForTimeout(1000); await shot("9-activity");
console.log(errors.length ? `PAGE ERRORS:\n${[...new Set(errors)].join("\n")}` : "no page errors");
await browser.close();

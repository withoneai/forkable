// Signed-out flow: landing → Start → Setup → Create my Connect app (stops before approval).
import { chromium } from "playwright";
const out = process.argv[2] ?? "/tmp/scout-setup";
const base = "http://localhost:5690";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: process.env.THEME ?? "light" });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(`${base}/`, { waitUntil: "networkidle" });
await page.getByRole("link", { name: /Open Scout/ }).first().click();
await page.waitForURL(/\/start/); await page.waitForTimeout(800);
await page.screenshot({ path: `${out}/1-start.png` });
await page.getByRole("link", { name: /Set up Sign in with One/ }).click();
await page.waitForURL(/\/setup\/connect/); await page.waitForTimeout(800);
await page.screenshot({ path: `${out}/2-setup.png` });
await page.getByRole("button", { name: /Create my Connect app/ }).click();
const popup = ctx.waitForEvent("page", { timeout: 70000 }).catch(() => null);
await page.getByText(/Waiting for you to approve in One|The One CLI/).first().waitFor({ timeout: 70000 });
const p2 = await popup;
console.log("approval page opened:", p2 ? new URL(p2.url()).host : "no");
if (p2) await p2.close();
await page.waitForTimeout(800);
await page.screenshot({ path: `${out}/3-waiting.png` });
const stop = page.getByRole("button", { name: "Stop" });
if (await stop.count()) { await stop.click(); await page.waitForTimeout(1500); }
await page.screenshot({ path: `${out}/4-stopped.png` });
console.log(errors.length ? `PAGE ERRORS: ${errors.join(" | ")}` : "no page errors");
await browser.close();

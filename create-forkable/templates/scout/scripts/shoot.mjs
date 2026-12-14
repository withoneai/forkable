// Screenshots of every screen, light and dark, desktop and phone. Used to check the UI before handing it over.
// node scripts/shoot.mjs [outDir] [path...]
import { chromium } from "playwright";
const out = process.argv[2] ?? "/tmp/scout-shots";
const paths = process.argv.slice(3).length ? process.argv.slice(3) : ["/", "/start", "/setup/connect", "/app/get-ready", "/app/companies", "/app/people", "/app/pipeline", "/app/playbook", "/app/hunts/new", "/app/sources", "/app/logs"];
const base = process.env.SCOUT_URL ?? "http://localhost:5690";
const browser = await chromium.launch({ channel: "chrome", headless: true });
for (const theme of (process.env.THEMES ?? "light,dark").split(",")) {
  for (const [vw, vh, tag] of (process.env.SIZES === "phone" ? [[390, 844, "phone"]] : process.env.SIZES === "all" ? [[1440, 900, "desk"], [390, 844, "phone"]] : [[1440, 900, "desk"]])) {
    const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: 1, colorScheme: theme });
    await ctx.addInitScript((t) => localStorage.setItem("scout-theme", t), theme);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    for (const p of paths) {
      await page.goto(base + p, { waitUntil: "networkidle" }).catch(() => {});
      await page.waitForTimeout(Number(process.env.WAIT ?? 900));
      const name = `${out}/${tag}-${theme}${p.replace(/[/?=&]/g, "_") || "_root"}.png`;
      await page.screenshot({ path: name, fullPage: process.env.FULL === "1" });
      console.log(name, errors.length ? `ERRORS: ${errors.splice(0).join(" | ").slice(0, 400)}` : "");
    }
    await ctx.close();
  }
}
await browser.close();

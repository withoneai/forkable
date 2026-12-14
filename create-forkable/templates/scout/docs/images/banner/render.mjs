// Renders docs/images/banner-dark.png and banner-light.png from banner.html (needs Playwright + Chrome).
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const here = dirname(fileURLToPath(import.meta.url));
const browser = await chromium.launch({ channel: "chrome" });
for (const theme of ["dark", "light"]) {
  const page = await browser.newPage({ viewport: { width: 2560, height: 880 } });
  await page.goto(`file://${join(here, "banner.html")}${theme === "light" ? "#light" : ""}`);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(here, "..", `banner-${theme}.png`) });
  await page.close();
}
await browser.close();

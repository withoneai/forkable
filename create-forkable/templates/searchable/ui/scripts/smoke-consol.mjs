#!/usr/bin/env node
// UI smoke for consolidation (audit C): one row per thing with its other tools, the records on
// expand and in the preview, the review queue with keys, and a person's Merged section.
//   SMOKE_URL=http://localhost:5785 node scripts/smoke-consol.mjs   (a running UI on its own port, never 5680)
// Runs in light and dark. Exits 0 when every step passes. Signs in to the Acme sample.
import { chromium } from "playwright";
import { watchRealHome } from "../../packages/core/src/real-home-guard.mjs";
// fails the run loudly if it touched the real ~/.search; sets SEARCHABLE_SMOKE=1 for every child
watchRealHome("smoke-consol.mjs");
const base = process.env.SMOKE_URL;
if (!base || /:(5680|52289)(\/|$)/.test(base)) { console.error("Set SMOKE_URL to your own UI (never the owner's 5680)."); process.exit(2); }
let failed = 0;
const step = async (name, fn) => { const t = Date.now(); try { await fn(); console.log(`  ok  ${name} (${Date.now() - t} ms)`); } catch (e) { failed++; console.log(`  FAIL ${name}: ${e.message}`); } };
const ok = (c, m) => { if (!c) throw new Error(m); };
const browser = await chromium.launch({ headless: !process.env.SMOKE_HEADED });
for (const theme of ["light", "dark"]) {
  console.log(theme);
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, colorScheme: theme });
  const p = await ctx.newPage();
  const errors = []; p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(base + "/");
  const r = await p.request.post(base + "/api/v1/sources/sample");
  ok(r.ok(), `sample sign-in ${r.status()}`);
  const search = async (q) => { await p.goto(base + "/"); await p.locator("input").first().fill(q); await p.keyboard.press("Enter"); await p.waitForSelector('[data-testid="result-row"]', { timeout: 15000 }); };
  await step("one row for the invite on two calendars, with the other tool", async () => {
    await search("lunch owen");
    const rows = p.locator('[data-testid="result-row"]').filter({ hasText: "Lunch w/ Owen" });
    ok((await rows.count()) === 1, `rows ${await rows.count()}`);
    ok((await rows.first().locator('[data-testid="thing-sources"]').count()) === 1, "no other-tools button");
  });
  await step("expand lists both records and why", async () => {
    await p.locator('[data-testid="thing-sources"]').first().click();
    const m = p.locator('[data-testid="result-row"] [data-testid="thing-members"] a');
    ok((await m.count()) === 2, `members ${await m.count()}`);
    ok((await p.locator('[data-testid="result-row"] [data-testid="merged-because"]').first().innerText()).includes("Same calendar invite"), "reason");
  });
  await step("the preview names where her tools keep it (never a bare count)", async () => {
    await p.locator('[data-testid="result-row"]').filter({ hasText: "Lunch w/ Owen" }).first().click({ position: { x: 300, y: 12 } });
    await p.waitForSelector('[data-testid="kept-in"]', { timeout: 8000 });
    const kept = await p.locator('[data-testid="kept-in"]').innerText();
    ok(/^(also in .+|in \d of your .+ accounts|\d times in .+)/im.test(kept) && !/places/i.test(kept), `kept in: ${kept.split("\n")[0]}`);
  });
  await step("a meeting and its notes are one row", async () => {
    await search("contract review");
    const row = p.locator('[data-testid="result-row"]').filter({ has: p.locator('[data-testid="thing-sources"]') });
    ok((await row.count()) >= 1, "no folded meeting");
  });
  await step("Review lists Ravi; M merges, U undoes", async () => {
    await p.goto(base + "/review");
    await p.waitForSelector('[data-testid="review-item"]', { timeout: 15000 });
    const first = p.locator('[data-testid="review-item"]').first();
    // S skips to Ravi (the queue may hold other pairs, like Acme's two web addresses)
    for (let i = 0; i < 5 && !(await first.innerText()).includes("ravi@initech.io"); i++) { await p.keyboard.press("s"); await p.waitForTimeout(150); }
    ok((await first.innerText()).includes("ravi@initech.io"), "Ravi reached with S");
    ok(/Review \(\d+\)/.test(await p.locator('nav a[href="/review"]').innerText()), "sidebar count");
    await p.keyboard.press("m");
    await p.waitForSelector("text=Merged Ravi M.", { timeout: 8000 });
    await p.keyboard.press("u");
    // Undo puts the question back: Ravi is in the list again
    await p.waitForSelector('[data-testid="review-item"]', { timeout: 8000 });
    await p.waitForTimeout(500);
    ok((await p.locator('[data-testid="review-item"]').allInnerTexts()).some((t) => t.includes("ravi@initech.io")), "Ravi back after undo");
  });
  await step("Answer many at once: a group with a preview, one press, and Undo all of it", async () => {
    await p.goto(base + "/review");
    // the sample's queue holds no group since the fold stopped depending on arrival order (your own domains
    // are never a company pair); the batch itself is covered by consolidate-gate.test.ts on a made-up vendor
    const q = await (await p.request.get(base + "/api/v1/review?limit=50")).json();
    if (!q.groups?.length) {
      await p.waitForSelector('[data-testid="review-item"]', { timeout: 15000 });
      ok((await p.locator('[data-testid="review-groups"]').count()) === 0, "no group section without a group");
      console.log("      (the sample has no group to answer at once: checked that none shows)");
      return;
    }
    await p.waitForSelector('[data-testid="review-groups"]', { timeout: 15000 });
    const g = p.locator('[data-testid^="review-group-"]').first();
    await g.locator("button[aria-expanded]").click();
    ok((await p.locator('[data-testid="group-preview"]').count()) === 1, "preview opens");
    const before = await p.locator('[data-testid="review-item"]').count();
    await g.getByRole("button", { name: /all/ }).first().click();
    await p.waitForSelector('[data-testid="batch-done"]', { timeout: 10000 });
    await p.getByRole("button", { name: "Undo all of it" }).click();
    await p.waitForTimeout(1200);
    ok((await p.locator('[data-testid="review-item"]').count()) === before, "the queue is back after Undo");
  });
  await step("a person's page says why each record is merged", async () => {
    const pr = (await (await p.request.get(base + "/api/v1/search?q=priya%40globex.com")).json()).results[0];
    const pid = pr.people.find((x) => x.role === "is")?.entityId;
    await p.goto(base + `/people/${pid}`);
    await p.waitForSelector('[data-testid="merged-person"]', { timeout: 10000 });
    ok((await p.locator('[data-testid="merged-person"]').first().innerText()).match(/very likely the same person/i) !== null && !/% sure/.test(await p.locator('[data-testid="merged-person"]').first().innerText()), "reason in words, not a percent");
  });
  await step("no page errors", async () => ok(!errors.length, errors.join("; ")));
  await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} failed` : "all steps passed");
process.exit(failed ? 1 : 0);

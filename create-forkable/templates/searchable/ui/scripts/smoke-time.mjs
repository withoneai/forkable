// Time smoke (LAUNCH-CONTRACT, audit D) on the Acme sample: every row names its time ("sent 12h",
// "starts Mon") with the whole time and its zone on hover; the sort menu reorders and Coming up
// lists only what is still ahead; the time chip's This week shows its range and clears; the As of
// pill opens the list of tools; a person's page has Coming up above Earlier. Runs in Asia/Qatar
// (light and dark) and once in America/Los_Angeles.
// Usage: SHOOT_URL=http://localhost:5788 [REAL=1] node ui/scripts/smoke-time.mjs [shotsDir]
//   REAL=1 adds the checks only the real server's sample can answer (the Globex signature call).
//   PW_PATH points at a playwright-core install (default /tmp/tc-shots/node_modules/playwright-core).
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { watchRealHome } from "../../packages/core/src/real-home-guard.mjs";
// fails the run loudly if it touched the real ~/.search; sets SEARCHABLE_SMOKE=1 for every child
watchRealHome("smoke-time.mjs");

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_PATH ?? "/tmp/tc-shots/node_modules/playwright-core");

const base = process.env.SMOKE_URL ?? process.env.SHOOT_URL ?? "http://localhost:5788";
if (/:(5680|52289)(\/|$)/.test(base)) { console.error("refusing the owner's running copy"); process.exit(2); }
const real = process.env.REAL === "1";
const label = process.env.LABEL ?? (real ? "real" : "mock");
const shots = process.argv[2] ?? null;
if (shots) mkdirSync(shots, { recursive: true });

let failed = 0, passed = 0;
const check = (name, ok, detail) => {
  if (ok) { passed++; console.log(`ok   ${name}`); } else { failed++; console.log(`FAIL ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail).slice(0, 400)}`}`); }
};
const WORDS = /^(sent|received|starts|started|due|was due|closes|close date|created|edited|held|on|first seen) \S/;
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/ui-time-${label}-${name}.png` }); };

const searchDone = async (page) => {
  await page.locator('[data-testid=results][data-loading="0"]').waitFor({ timeout: 30000 });
  await page.getByTestId("result-row").first().waitFor({ timeout: 30000 });
};
/** Picks a menu item by its text from the open menu. */
const pick = async (page, text) => { await page.getByRole("menuitem").filter({ hasText: new RegExp(`^${text}`) }).first().click(); };

const passes = [
  { tz: "Asia/Qatar", theme: "light" },
  { tz: "Asia/Qatar", theme: "dark" },
  { tz: "America/Los_Angeles", theme: "light" },
];
const browser = await chromium.launch();
for (const { tz, theme } of passes) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme, timezoneId: tz, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const tag = (s) => `[${label} ${tz} ${theme}] ${s}`;
  const short = `${tz === "Asia/Qatar" ? "qa" : "la"}-${theme}`;
  // every search the page makes, read in the page: the mock answers in the browser, so the
  // network never sees it; whatever is assigned to window.fetch later (the mock) is wrapped too
  await page.addInitScript(() => {
    window.__searches = [];
    const wrap = (f) => async (input, init) => {
      const res = await f(input, init);
      try {
        const u = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
        if (u.pathname === "/api/v1/search" && res.ok) res.clone().json().then((body) => window.__searches.push({ params: Object.fromEntries(u.searchParams), body })).catch(() => {});
      } catch { /* not a URL */ }
      return res;
    };
    let cur = wrap(window.fetch.bind(window));
    Object.defineProperty(window, "fetch", { configurable: true, get: () => cur, set: (v) => { cur = wrap(v); } });
  });
  // waits up to 10 s for a matching search to land (its body is read after the response)
  const lastSearch = async (pred) => {
    for (let i = 0; i < 40; i++) {
      const all = await page.evaluate(() => window.__searches ?? []);
      const hit = [...all].reverse().find((s) => pred(s.params));
      if (hit) return hit;
      await page.waitForTimeout(250);
    }
    return undefined;
  };

  await page.goto(`${base}/start`);
  await page.evaluate((t) => { localStorage.clear(); localStorage.setItem("search.theme", t); localStorage.setItem("search.dock.open", "0"); sessionStorage.clear(); }, theme);
  // through the page, so the in-browser mock answers too
  // (the mock installs itself as the app boots, so the first calls may still reach Vite)
  const api = async (path) => {
    for (let i = 0; ; i++) {
      const out = await page.evaluate((p) => fetch(p, { credentials: "same-origin" }).then((r) => r.text()), path);
      try { return JSON.parse(out); } catch { if (i > 20) throw new Error(`${path} answered ${out.slice(0, 60)}`); await page.waitForTimeout(300); }
    }
  };
  const me = await api("/api/v1/me");
  if (!me.signedIn) {
    await page.reload();
    await page.getByTestId("try-sample").click();
    await page.waitForURL((u) => !u.pathname.startsWith("/start"), { timeout: 120000 }).catch(() => {});
    await page.waitForTimeout(1500);
  }

  // 1. every row has a time cell: a kind word, and the whole time with its zone on hover
  await page.goto(`${base}/?q=globex`);
  await searchDone(page);
  await page.waitForTimeout(300);
  const cells = await page.getByTestId("result-row").evaluateAll((rows) => rows.map((r) => {
    const c = r.querySelector("[data-testid=time-cell]");
    return { title: r.querySelector("[data-testid]") ? r.getAttribute("data-id") : null, text: c?.textContent ?? null, kind: c?.getAttribute("data-when-kind") ?? null, tip: c?.getAttribute("title") ?? null };
  }));
  const noCell = cells.filter((c) => !c.text || !c.kind);
  check(tag(`every row has a time cell (${cells.length} rows)`), cells.length > 0 && noCell.length === 0, noCell.slice(0, 3));
  const badWord = cells.filter((c) => c.text && !WORDS.test(c.text));
  check(tag("every time cell starts with what the time is"), badWord.length === 0, badWord.slice(0, 3));
  // a time of day names its zone; a date with no time (a due or close date, an all-day event) is the same date everywhere and names none
  const isDate = (t) => /(Due|Closes|Close date|Was due)\b/.test(t) || /all day/.test(t) || !/\d{2}:\d{2}/.test(t);
  const noZone = cells.filter((c) => !isDate(c.tip ?? "") && !/GMT/.test(c.tip ?? ""));
  check(tag("every time of day in a tooltip names the zone (GMT)"), noZone.length === 0, noZone.slice(0, 3));
  const dateZone = cells.filter((c) => isDate(c.tip ?? "") && /your time/.test(c.tip ?? ""));
  check(tag("a date with no time of day names no zone"), dateZone.length === 0, dateZone.slice(0, 3));
  const bare = cells.filter((c) => /^(starts|started|due|closes|on|held) (Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/.test(c.text));
  check(tag("never a bare weekday"), bare.length === 0, bare.slice(0, 3));
  check(tag("no row says Updated from the created time"), (await page.getByTestId("result-row").filter({ hasText: /\bUpdated\b/ }).count()) === 0);
  const tzSent = (await lastSearch((p) => p.q === "globex"))?.params.tz;
  check(tag("search sends the browser zone"), tzSent === tz, tzSent);
  await shot(page, `rows-${short}`);

  // 2. As of pill: present, opens the list of tools
  const pill = page.getByTestId("as-of");
  check(tag("As of pill shows a time in her own clock"), /^As of \d{1,2}:\d\d/.test((await pill.textContent().catch(() => "")) ?? ""), await pill.textContent().catch(() => null));
  await pill.click();
  await page.getByTestId("as-of-list").waitFor({ timeout: 5000 });
  await page.waitForTimeout(250);
  const asRows = await page.getByTestId("as-of-row").count();
  check(tag(`As of list lists each tool (${asRows})`), asRows > 0);
  await shot(page, `asof-${short}`);
  await page.keyboard.press("Escape");
  check(tag("As of list closes on Escape"), (await page.getByTestId("as-of-list").count()) === 0);

  // 3. sort menu: Newest reorders, Coming up lists only what is ahead, soonest first
  const bestOrder = await page.getByTestId("result-row").evaluateAll((rs) => rs.map((r) => r.getAttribute("data-id")));
  await page.getByTestId("sort-menu").click();
  await pick(page, "Newest");
  await page.locator('[data-testid=sort-menu][data-sort="newest"]').waitFor({ timeout: 15000 });
  await searchDone(page);
  await page.waitForTimeout(300);
  const newest = (await lastSearch((p) => p.sort === "newest"))?.body;
  const newestAts = (newest?.results ?? []).map((r) => Date.parse(r.when.at));
  check(tag("Newest asks the server for newest"), newest?.sort === "newest", newest?.sort);
  const newestOrder = await page.getByTestId("result-row").evaluateAll((rs) => rs.map((r) => r.getAttribute("data-id")));
  check(tag("Newest changes the order"), newestOrder.join() !== bestOrder.join());
  check(tag("Newest is newest first by the time shown"), newestAts.filter((t) => t <= Date.now()).every((t, i, a) => i === 0 || a[i - 1] >= t), newestAts.slice(0, 6));

  // a query with things ahead in both samples (the mock has no future Globex item)
  if (!real) { await page.goto(`${base}/?q=${encodeURIComponent("call")}`); await searchDone(page); }
  await page.getByTestId("sort-menu").click();
  await pick(page, "Coming up");
  await page.locator('[data-testid=sort-menu][data-sort="upcoming"]').waitFor({ timeout: 15000 });
  await page.locator('[data-testid=results][data-loading="0"]').waitFor({ timeout: 30000 });
  await page.waitForTimeout(400);
  const up = (await lastSearch((p) => p.sort === "upcoming"))?.body;
  const upRows = up?.results ?? [];
  const now = Date.now();
  check(tag(`Coming up shows only future rows (${upRows.length})`), upRows.length > 0 && upRows.every((r) => r.upcoming || Date.parse(r.when.at) > now), upRows.filter((r) => !(r.upcoming || Date.parse(r.when.at) > now)).map((r) => r.title));
  check(tag("Coming up is soonest first"), upRows.every((r, i) => i === 0 || Date.parse(upRows[i - 1].when.at) <= Date.parse(r.when.at)));
  const shownUp = await page.getByTestId("result-row").count();
  check(tag("the list shows the Coming up rows"), shownUp === upRows.length, { shownUp, n: upRows.length });
  if (real) check(tag("Coming up has the Globex renewal signature call"), upRows.some((r) => /signature call/i.test(r.title)), upRows.map((r) => r.title));
  await shot(page, `upcoming-${short}`);
  await page.getByTestId("sort-menu").click();
  await pick(page, "Best match");
  await page.locator('[data-testid=sort-menu][data-sort="best"]').waitFor({ timeout: 15000 });

  // 4. the words set the sort: "latest globex" reads as Newest and the menu says so
  await page.goto(`${base}/?q=${encodeURIComponent("latest globex")}`);
  await searchDone(page);
  const wordsSort = await page.getByTestId("sort-menu").getAttribute("data-sort");
  check(tag("\"latest\" in the words shows Newest in the menu"), wordsSort === "newest", wordsSort);

  // 5. time chip: This week shows its range; clearing it brings every time back
  await page.evaluate(() => localStorage.removeItem("search.results.v1"));
  await page.goto(`${base}/?q=globex`);
  await searchDone(page);
  const allTotal = (await lastSearch((p) => p.q === "globex" && !p.since))?.body.total;
  await page.getByTestId("time-chip").click();
  await pick(page, "This week");
  await page.getByTestId("range-note").waitFor({ timeout: 15000 });
  const range = (await page.getByTestId("range-note").textContent()) ?? "";
  check(tag(`This week shows its range ("${range.trim()}")`), /^[A-Z][a-z]{2} \d{1,2} to [A-Z][a-z]{2} \d{1,2}$/.test(range.trim()), range);
  const wk = (await lastSearch((p) => !!p.since));
  check(tag("This week sends since and until as dates"), /^\d{4}-\d{2}-\d{2}$/.test(wk?.params.since ?? "") && /^\d{4}-\d{2}-\d{2}$/.test(wk?.params.until ?? ""), wk?.params);
  check(tag("the server read the same week"), !!wk?.body.timeFilter?.since && wk.body.timeFilter.since.slice(0, 10) === wk.params.since, wk?.body.timeFilter);
  const days = (Date.parse(`${wk?.params.until}T00:00:00Z`) - Date.parse(`${wk?.params.since}T00:00:00Z`)) / 86400000;
  check(tag("This week is Monday to Sunday"), days === 6 && new Date(`${wk?.params.since}T12:00:00Z`).getUTCDay() === 1, wk?.params);
  const chipText = (await page.getByTestId("time-chip").textContent())?.trim();
  check(tag("the chip says This week"), chipText === "This week", chipText);
  await shot(page, `week-${short}`);
  await page.getByTestId("range-clear").click();
  await page.waitForFunction(() => !document.querySelector("[data-testid=range-note]"), null, { timeout: 15000 }).catch(() => {});
  check(tag("clearing the range removes it"), (await page.getByTestId("range-note").count()) === 0 && !new URL(page.url()).searchParams.get("since"));
  await searchDone(page);
  const after = (await lastSearch((p) => p.q === "globex" && !p.since))?.body.total;
  check(tag("clearing brings the whole list back"), after === allTotal, { after, allTotal, url: page.url() });

  // 6. custom dates
  await page.getByTestId("time-chip").click();
  await pick(page, "Custom");
  await page.getByTestId("time-custom").waitFor({ timeout: 5000 });
  const anyRow = (newest?.results ?? []).find((r) => !r.when.dateOnly && Date.parse(r.when.at) <= now);
  const day = anyRow ? anyRow.when.at.slice(0, 10) : null;
  if (day) {
    await page.getByTestId("time-from").fill(day);
    await page.getByTestId("time-to").fill(day);
    await page.getByTestId("time-custom").getByRole("button", { name: "Apply" }).click();
    await page.getByTestId("range-note").waitFor({ timeout: 15000 });
    const cust = (await lastSearch((p) => p.since === day));
    check(tag(`Custom sends the picked day (${day})`), cust?.params.until === day, { params: cust?.params, url: page.url(), from: await page.getByTestId("time-from").inputValue().catch(() => null) });
    check(tag("Custom day shows one date in the note"), /^[A-Z][a-z]{2} \d{1,2}$/.test(((await page.getByTestId("range-note").textContent()) ?? "").trim()), await page.getByTestId("range-note").textContent());
    check(tag("the server read that one day"), cust?.body.timeFilter?.since?.slice(0, 10) === day && Date.parse(cust.body.timeFilter.until) - Date.parse(cust.body.timeFilter.since) === 86400000, cust?.body.timeFilter);
    await page.getByTestId("range-clear").click();
  } else check(tag("a past row to pick a custom day from"), false);

  // 7. a person's page: Coming up above Earlier
  const ents = await api("/api/v1/entities?q=priya");
  const priya = ents.find((e) => e.name === "Priya Shah");
  await page.goto(`${base}/people/${priya?.id}`);
  await page.getByTestId("earlier").waitFor({ timeout: 20000 });
  const cu = page.getByTestId("coming-up");
  const hasCu = (await cu.count()) > 0;
  const ent = await api(`/api/v1/entities/${priya?.id}?tz=${encodeURIComponent(tz)}`);
  check(tag(`Priya's page has Coming up when anything is ahead (${ent.upcomingTotal})`), hasCu === ent.upcomingTotal > 0);
  if (hasCu) {
    const a = await cu.boundingBox(), b = await page.getByTestId("earlier").boundingBox();
    check(tag("Coming up sits above Earlier"), !!a && !!b && a.y < b.y);
    const upTimes = await cu.getByTestId("timeline-row").evaluateAll((rs) => rs.map((r) => r.getAttribute("data-upcoming")));
    check(tag("Coming up rows are all ahead"), upTimes.every((x) => x === "1"), upTimes);
  }
  if (real) {
    const titles = hasCu ? await cu.getByTestId("timeline-row").evaluateAll((rs) => rs.map((r) => r.getAttribute("data-title"))) : [];
    check(tag("Globex renewal signature call is under Coming up"), titles.some((t) => /Globex renewal signature call/.test(t ?? "")), titles);
  }
  const earlierCells = await page.getByTestId("earlier").getByTestId("time-cell").count();
  check(tag("Earlier rows carry time cells"), earlierCells > 0 && earlierCells === await page.getByTestId("earlier").getByTestId("timeline-row").count());
  check(tag("the entity page has the As of pill"), (await page.getByTestId("as-of").count()) === 1);
  await shot(page, `entity-${short}`);

  // 8. mock only: a tool behind turns the pill to a warning with a sign-in button
  if (!real && theme === "light" && tz === "Asia/Qatar") {
    await page.evaluate(() => { localStorage.setItem("search.mock.freshness", "behind"); localStorage.removeItem("search.results.v1"); });
    await page.goto(`${base}/?q=globex`);
    await searchDone(page);
    const t = (await page.getByTestId("as-of").textContent()) ?? "";
    check(tag(`a tool behind shows in the pill ("${t}")`), /needs? you to sign in|behind|not updating/.test(t), t);
    await page.getByTestId("as-of").click();
    check(tag("needs sign-in offers Sign in again"), (await page.getByTestId("as-of-list").getByRole("button", { name: "Sign in again" }).count()) > 0);
    await shot(page, "asof-behind");
    await page.evaluate(() => localStorage.removeItem("search.mock.freshness"));
  }
  await ctx.close();
}
await browser.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

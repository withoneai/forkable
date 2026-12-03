// Smoke test for the first run's server side (docs/ONBOARDING.md): the per-person progress on /me, the
// closed list of marks, marks written once and both landing when sent together, tips and the checklist
// turned off and on, what setup proposes, the setup save and its checks, and reset. Runs against a live
// server on the Acme sample, as a fresh visitor each run. No keys, no network beyond the server.
// Run: REMAIL_BASE=http://127.0.0.1:51796 pnpm exec tsx scripts/smoke-onboarding.ts
import type { MeResponse, OnboardingSuggestions, OnboardingView } from "@remail/core";

const BASE = (process.env.REMAIL_BASE ?? "http://127.0.0.1:51789").replace(/\/$/, "");
let cookie = "";
let failures = 0;
let count = 0;
function check(name: string, ok: boolean, detail?: string) {
  count++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), origin: BASE },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
const mark = (b: unknown) => call("POST", "/onboarding", b);

console.log("# before any visit");
{
  const me = await call("GET", "/me");
  check("no user, no onboarding", me.json.onboarding === null);
  const r = await mark({ learned: "pick" });
  check("a mark with no user is refused", r.status === 401, String(r.status));
}

const mb = (await call("POST", "/mailboxes/sample")).json as { id: string; onboarded: boolean };
console.log("\n# a fresh sample visitor");
{
  check("the sample opens set up (it goes straight to Next)", mb.onboarded === true);
  const me = (await call("GET", "/me")).json as MeResponse;
  const o = me.onboarding!;
  check("nothing learned yet", o.learned.length === 0 && !o.tipsOff);
  check("five checklist items", o.checklist.total === 5 && o.checklist.items.map((i) => i.key).join(",") === "next,handoff,goal,ask,brief");
  check("no free progress: the sample's own goals do not tick Pick a goal", o.checklist.items.find((i) => i.key === "goal")?.done === false && o.checklist.done === 0);
}

console.log("\n# marks");
{
  for (const bad of [{ learned: "everything" }, { done: "send" }, { done: "goal" }, { learned: "pick", done: "ask" }, { tipsOff: "yes" }, "pick", {}]) {
    const r = await mark(bad);
    check(`refused: ${JSON.stringify(bad)}`, r.status === 400, String(r.status));
  }
  // A send is also a first answered card: the UI sends both at once. Both must land.
  const [a, b, c] = await Promise.all([mark({ learned: "pick" }), mark({ learned: "twoKey" }), mark({ done: "brief" })]);
  check("three marks at once all answer", [a, b, c].every((r) => r.status === 200));
  const after = (await call("GET", "/me")).json.onboarding as OnboardingView;
  check("all three landed", ["pick", "twoKey"].every((k) => after.learned.includes(k as never)) && after.checklist.items.find((i) => i.key === "brief")?.done === true, after.learned.join(","));
  check("learning pick ticks Answer a card", after.checklist.items.find((i) => i.key === "next")?.done === true);
  check("learned on the sample only, so the first real send shows the tip again", after.twoKeyOnSampleOnly === true);
  const again = (await mark({ learned: "pick" })).json as OnboardingView;
  check("a repeated mark changes nothing", again.checklist.done === after.checklist.done && again.learned.length === after.learned.length);
  check("tips off", ((await mark({ tipsOff: true })).json as OnboardingView).tipsOff === true);
  check("tips back on", ((await mark({ tipsOff: false })).json as OnboardingView).tipsOff === false);
  check("checklist hidden", ((await mark({ checklistHidden: true })).json as OnboardingView).checklist.hidden === true);
  check("and shown again", ((await mark({ checklistHidden: false })).json as OnboardingView).checklist.hidden === false);
}

console.log("\n# what setup proposes");
{
  const s = (await call("GET", `/mailboxes/${mb.id}/onboarding/suggestions`)).json as OnboardingSuggestions;
  check("goals come from the sample's own mail", s.goals.length >= 2 && s.goals.every((g) => /^Found in \d+ synced emails$/.test(g.why)), s.goals.map((g) => g.title).join(", "));
  check("no goal that fits everyone", !s.goals.some((g) => /waiting on me|money or a signature/i.test(g.title)));
  check("at most four goals, most matches first", s.goals.length <= 4 && s.goals.every((g, i) => i === 0 || s.goals[i - 1]!.matches >= g.matches));
  check("VIPs from sent mail, never Dana herself", s.vips.length > 0 && !s.vips.some((v) => v.email === "dana@acme.com"), s.vips.map((v) => v.email).join(","));
  check("each VIP says why", s.vips.every((v) => /^You wrote to them/.test(v.reason)));
  check("says how much mail it read", s.basis > 0, String(s.basis));
}

console.log("\n# the setup save");
{
  const bad = await call("POST", `/mailboxes/${mb.id}/onboarding/setup`, { vips: [{ name: "x", email: "not an address" }] });
  check("a bad address is refused", bad.status === 400);
  const many = await call("POST", `/mailboxes/${mb.id}/onboarding/setup`, { goals: [1, 2, 3, 4].map((i) => ({ title: `G${i}` })) });
  check("four goals are refused", many.status === 400);
  const before = (await call("GET", `/mailboxes/${mb.id}/goals`)).json as { title: string; position: number }[];
  const ok = await call("POST", `/mailboxes/${mb.id}/onboarding/setup`, {
    vips: [{ name: "Smoke Person", email: "Smoke.Person@Example.com" }, { name: "Smoke Person", email: "smoke.person@example.com" }],
    goals: [{ title: "Smoke goal one", detail: "first" }, { title: "Smoke goal two", detail: "" }],
    timezone: "Asia/Qatar",
  });
  check("saves", ok.status === 200 && ok.json.vips === 1 && ok.json.goals === 2, JSON.stringify(ok.json));
  check("a goal the person set ticks Pick a goal", ((await call("GET", "/me")).json as MeResponse).onboarding!.checklist.items.find((i) => i.key === "goal")?.done === true);
  const goals = (await call("GET", `/mailboxes/${mb.id}/goals`)).json as { title: string; position: number }[];
  const one = goals.find((g) => g.title === "Smoke goal one")!, two = goals.find((g) => g.title === "Smoke goal two")!;
  check("new goals come after the ones already there, in the order ticked", !!one && !!two && one.position < two.position && before.every((g) => g.position < one.position));
  const vips = (await call("GET", `/mailboxes/${mb.id}/vips`)).json as { match: string }[];
  check("a VIP once, lower-cased", vips.filter((v) => v.match === "smoke.person@example.com").length === 1);
  const again = await call("POST", `/mailboxes/${mb.id}/onboarding/setup`, { vips: [{ name: "Smoke Person", email: "smoke.person@example.com" }], goals: [{ title: "smoke goal ONE" }] });
  check("saving the same again adds nothing", again.json.vips === 0 && again.json.goals === 0, JSON.stringify(again.json));
  const settings = (await call("GET", `/mailboxes/${mb.id}/settings`)).json as { onboarded: boolean; timezone: string };
  check("the sample's own time zone is kept (only an unset one is filled)", settings.timezone === "America/Los_Angeles" && settings.onboarded);
}

console.log("\n# reset");
{
  const r = (await call("POST", `/mailboxes/${mb.id}/onboarding/reset`)).json as OnboardingView;
  check("tips and checklist start over", r.learned.length === 0 && r.checklist.items.every((i) => !i.done));
  const me = (await call("GET", "/me")).json as MeResponse;
  check("the sample stays set up (it has no setup screen)", me.mailboxes.find((m) => m.id === mb.id)?.onboarded === true);
}

console.log(`\n${count - failures}/${count} passed`);
if (failures) process.exit(1);

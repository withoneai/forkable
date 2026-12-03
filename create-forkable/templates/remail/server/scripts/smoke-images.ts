// Smoke test for mail pictures fetched by the server (GET /mailboxes/:id/messages/:messageId/images/:n). A stub image
// host runs on 127.0.0.1 and is reached only under made-up names that the test allowance (passed in code, in Deps)
// lets through; nothing here touches the internet. It models the real Drive case: the host answers 403 text/html to
// an image subresource request and 303 then 200 image/png to a navigation.
// Needs a Postgres to make a scratch database in (dropped at the end): SMOKE_PG, by default this worktree's 55444.
// Run: pnpm exec tsx scripts/smoke-images.ts
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { eq } from "drizzle-orm";
import { ImageCache, ImageGate, createDb, ensureDatabase, mailImagePath, mailImageRefs, newId, runMigrations, schema } from "@remail/core";
import { createApp } from "../src/app.js";
import { loadEnv } from "../src/config.js";
import type { Deps } from "../src/deps.js";
import { createHub } from "../src/events.js";

let failures = 0;
let count = 0;
function check(name: string, ok: boolean, detail?: string) {
  count++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

// ---- the stub image host ---------------------------------------------------------------
let live = 0, most = 0;
const hits: { host: string; path: string; dest?: string; cookie?: string; referer?: string }[] = [];
const stub = createServer((req: IncomingMessage, res: ServerResponse) => {
  const host = (req.headers.host ?? "").replace(/:\d+$/, "");
  const u = new URL(req.url ?? "/", "http://x");
  hits.push({ host, path: `${u.pathname}${u.search}`, dest: req.headers["sec-fetch-dest"] as string | undefined, cookie: req.headers.cookie, referer: req.headers.referer });
  // Drive's shape: uc?export=download refuses image requests, sends navigations on to the file host.
  if (host === "docs.stub.test" && u.pathname === "/uc") {
    if (req.headers["sec-fetch-dest"] === "image" || req.headers["sec-fetch-mode"] !== "navigate") { res.writeHead(403, { "content-type": "text/html" }); res.end("<html><body>Forbidden</body></html>"); return; }
    res.writeHead(303, { location: `http://files.stub.test:${PORT}/download?id=${u.searchParams.get("id")}` });
    res.end();
    return;
  }
  if (host === "files.stub.test" && u.pathname === "/download") { res.writeHead(200, { "content-type": "image/png", "cross-origin-resource-policy": "same-site" }); res.end(PNG); return; }
  if (u.pathname === "/logo.png") { res.writeHead(200, { "content-type": "application/octet-stream", "set-cookie": "track=1" }); res.end(PNG); return; }
  if (u.pathname === "/hop") { const k = Number(u.searchParams.get("k") ?? 0); res.writeHead(302, { location: k > 0 ? `/hop?k=${k - 1}` : "/logo.png" }); res.end(); return; }
  if (u.pathname === "/to-private") { res.writeHead(302, { location: `http://10.0.0.7:${PORT}/logo.png` }); res.end(); return; }
  if (u.pathname === "/to-rebind") { res.writeHead(302, { location: `http://rebind.stub.test:${PORT}/logo.png` }); res.end(); return; }
  if (u.pathname === "/page") { res.writeHead(200, { "content-type": "image/png" }); res.end("<!doctype html><title>secret page</title><p>internal</p>"); return; }
  if (u.pathname === "/huge") {
    res.writeHead(200, { "content-type": "image/png" });
    const chunk = Buffer.alloc(256 * 1024);
    PNG.copy(chunk);
    let n = 0;
    const push = () => { while (n < 48) { n++; if (!res.write(chunk)) { res.once("drain", push); return; } } res.end(); };
    push();
    return;
  }
  if (u.pathname === "/pixel.gif") { res.writeHead(200, { "content-type": "image/gif" }); res.end(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64")); return; }
  if (u.pathname === "/slow.png") {
    live++; most = Math.max(most, live);
    setTimeout(() => { live--; res.writeHead(200, { "content-type": "image/png" }); res.end(PNG); }, 250);
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise<void>((r) => stub.listen(0, "127.0.0.1", () => r()));
const PORT = (stub.address() as { port: number }).port;

// Names in the stub world. Only these three may reach 127.0.0.1; evil.stub.test also points there and must be refused.
const ALLOWED = new Set(["img.stub.test", "docs.stub.test", "files.stub.test"]);
const DNS: Record<string, string[]> = { "img.stub.test": ["127.0.0.1"], "docs.stub.test": ["127.0.0.1"], "files.stub.test": ["127.0.0.1"], "evil.stub.test": ["127.0.0.1"], "rebind.stub.test": ["127.0.0.1"] };

// ---- the app -------------------------------------------------------------------------------
// A grant that answers Gmail's get thread with one HTML message, for the long-mail check. Nothing else is called.
const LONG_HTML = { value: "" };
const GRANT = {
  async runAction(_userId: string, req: { method: string; path: string }) {
    const m = req.path.match(/\/threads\/([^/]+)$/);
    if (m && req.method === "GET") {
      const id = decodeURIComponent(m[1]!);
      return { ok: true, status: 200, blockedByGrant: false, refusal: null, data: { id, messages: [{ id: `${id}-m1`, threadId: id, payload: { mimeType: "text/html", body: { data: Buffer.from(LONG_HTML.value).toString("base64url") } } }] } };
    }
    return { ok: true, status: 200, blockedByGrant: false, refusal: null, data: {} };
  },
} as unknown as Deps["oneConnect"];

const PGURL = process.env.SMOKE_PG ?? "postgres://remail:remail@127.0.0.1:55444";
const NAME = `remail_smoke_images_${Date.now()}`;
await ensureDatabase(`${PGURL}/postgres`, NAME);
const { db, pool } = createDb(`${PGURL}/${NAME}`);
await runMigrations(db);
const cacheDir = await mkdtemp(join(tmpdir(), "remail-smoke-images-"));
const env = { ...loadEnv(), LOCAL: false, HOME: cacheDir } as ReturnType<typeof loadEnv>;
const deps: Deps = {
  db, env, oneConnect: GRANT, hub: createHub(), connectSetup: null, version: "smoke",
  scheduler: { kick: async () => {}, isSyncing: () => false, judgingCount: async () => 0 } as unknown as Deps["scheduler"],
  dbInfo: { kind: "external", url: "smoke", dataDir: null },
  imageIo: { resolve: async (h) => DNS[h] ?? [], allowAddress: (h, a) => ALLOWED.has(h) && a === "127.0.0.1", maxBytes: 4 * 1024 * 1024 },
  imageCache: new ImageCache(join(cacheDir, "images")),
  imageGate: new ImageGate({ perMinute: 40, slots: 2 }),
};
const app = createApp(deps, { mountConnect: false });

async function person(name: string) {
  const userId = newId("usr");
  const mailboxId = newId("mbx");
  const sid = `sid_smoke_images_${name}_000001`;
  await db.insert(schema.users).values({ id: userId, name });
  await db.insert(schema.sessions).values({ sid, userId });
  await db.insert(schema.mailboxes).values({ id: mailboxId, userId, source: "live", mode: "connect", connectionKey: `live::gmail::default::${name}`, address: `${name}@acme.example`, label: name, syncState: { initialImportDone: true } });
  return { userId, mailboxId, sid };
}
async function message(mailboxId: string, html: string) {
  const threadId = `${mailboxId}:t${newId("t")}`;
  const id = `${mailboxId}:m${newId("m")}`;
  await db.insert(schema.threads).values({ id: threadId, gmailId: threadId.split(":")[1]!, mailboxId, subject: "Pictures", lastMessageAt: new Date() });
  await db.insert(schema.messages).values({ id, gmailId: id.split(":")[1]!, threadId, mailboxId, fromName: "Acme", fromEmail: "news@acme.example", date: new Date(), subject: "Pictures", body: "Pictures", html });
  return id;
}

const dana = await person("dana");
const omar = await person("omar");
const html = `<html><body>
<p>Hi Dana,</p>
<img src="http://img.stub.test:${PORT}/logo.png" width="120" height="40">
<img src="http://docs.stub.test:${PORT}/uc?export=download&amp;id=SIG1" alt="signature">
<img src="http://img.stub.test:${PORT}/hop?k=3">
<img src="http://img.stub.test:${PORT}/to-private">
<img src="http://evil.stub.test:${PORT}/logo.png">
<img src="http://img.stub.test:${PORT}/page">
<img src="http://img.stub.test:${PORT}/huge">
<img src="http://img.stub.test:${PORT}/pixel.gif" width="1" height="1">
<img src="http://img.stub.test:${PORT}/hop?k=7">
<img src="http://img.stub.test:${PORT}/to-rebind">
<div style="background-image:url('http://img.stub.test:${PORT}/logo.png?bg')">card</div>
</body></html>`;
const msgId = await message(dana.mailboxId, html);
const refs = mailImageRefs(html);
const N = (path: string) => refs.findIndex((r) => r.url.includes(path));

async function image(who: { sid: string }, mailboxId: string, messageId: string, n: number | string) {
  const path = typeof n === "number" ? mailImagePath(mailboxId, messageId, n) : `${mailImagePath(mailboxId, messageId, 0).replace(/0$/, "")}${n}`;
  const res = await app.request(path, { headers: { cookie: `remail_sid=${who.sid}` } });
  const body = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get("content-type"), headers: res.headers, body };
}
const hitsTo = (pathPart: string) => hits.filter((h) => h.path.includes(pathPart)).length;

console.log("# a normal picture");
const logo = await image(dana, dana.mailboxId, msgId, N("/logo.png"));
check("a png comes back", logo.status === 200 && logo.type === "image/png" && logo.body.length === PNG.length, `${logo.status} ${logo.type}`);
check("typed by its bytes, not the host's octet-stream", logo.type === "image/png");
check("nosniff, sandbox CSP, same-origin CORP, private cache", logo.headers.get("x-content-type-options") === "nosniff" && logo.headers.get("content-security-policy") === "default-src 'none'; sandbox" && logo.headers.get("cross-origin-resource-policy") === "same-origin" && logo.headers.get("cache-control") === "private, max-age=86400");
check("the host's cookie is not passed on", !logo.headers.get("set-cookie"));
const h = hits.find((x) => x.path === "/logo.png")!;
check("the host got no cookie, no referer, and a navigation", !h.cookie && !h.referer && h.dest === "document");
const again = await image(dana, dana.mailboxId, msgId, N("/logo.png"));
check("a second open comes from the cache", again.status === 200 && hitsTo("/logo.png") === 1, `${hitsTo("/logo.png")} hits`);

console.log("\n# the Drive shape: 403 to images, 303 then 200 to navigations");
const sig = await image(dana, dana.mailboxId, msgId, N("/uc?"));
check("the signature image comes back through the 303", sig.status === 200 && sig.type === "image/png", `${sig.status}`);
check("the uc link was asked as a navigation, then the file host", hits.some((x) => x.host === "docs.stub.test" && x.dest === "document") && hits.some((x) => x.host === "files.stub.test"));
// What a browser's own image request gets from the same host: the reason the reader cannot load it directly.
const { request } = await import("node:http");
const asImage = await new Promise<number>((r) => request({ host: "127.0.0.1", port: PORT, path: "/uc?export=download&id=SIG1", headers: { host: `docs.stub.test:${PORT}`, "sec-fetch-dest": "image", "sec-fetch-mode": "no-cors" } }, (res) => { res.resume(); r(res.statusCode ?? 0); }).end());
check("the stub refuses an image request like the real host (403 html)", asImage === 403, String(asImage));

console.log("\n# redirects and addresses");
check("a chain of 4 redirects is followed", (await image(dana, dana.mailboxId, msgId, N("/hop?k=3"))).status === 200);
check("more than 5 redirects is refused", (await image(dana, dana.mailboxId, msgId, N("/hop?k=7"))).status === 404);
const before = hits.length;
const priv = await image(dana, dana.mailboxId, msgId, N("/to-private"));
check("a redirect to a private address is refused, and never called", priv.status === 404 && hits.slice(before).every((x) => x.host !== "10.0.0.7") && hits.length === before + 1);
const evil = await image(dana, dana.mailboxId, msgId, N("evil.stub.test"));
check("a host that resolves to 127.0.0.1 is refused", evil.status === 404 && !hits.some((x) => x.host === "evil.stub.test"));
check("a redirect to a name that resolves to 127.0.0.1 is refused", (await image(dana, dana.mailboxId, msgId, N("/to-rebind"))).status === 404 && !hits.some((x) => x.host === "rebind.stub.test"));

console.log("\n# what is not a picture");
const page = await image(dana, dana.mailboxId, msgId, N("/page"));
check("a page that says image/png is a 404, with nothing of it echoed", page.status === 404 && page.body.length === 0 && !page.headers.get("content-type")?.includes("html"));
const huge = await image(dana, dana.mailboxId, msgId, N("/huge"));
check("an oversize body is cut off (404)", huge.status === 404 && huge.body.length === 0);
const pixelBefore = hitsTo("/pixel.gif");
const pixel = await image(dana, dana.mailboxId, msgId, N("/pixel.gif"));
check("a tracking pixel is never fetched", pixel.status === 404 && hitsTo("/pixel.gif") === pixelBefore && pixelBefore === 0);
check("a background image in a style attribute is served", (await image(dana, dana.mailboxId, msgId, N("?bg"))).status === 200);

console.log("\n# who may ask");
check("an index out of range is a 404", (await image(dana, dana.mailboxId, msgId, refs.length + 3)).status === 404);
check("a non-number index is a 404", (await image(dana, dana.mailboxId, msgId, "1e2")).status === 404);
check("someone else's mailbox is a 404", (await image(omar, dana.mailboxId, msgId, N("/logo.png"))).status === 404);
const omarsMsg = await message(omar.mailboxId, `<img src="http://img.stub.test:${PORT}/logo.png?omar">`);
check("a message from another mailbox under your own mailbox id is a 404", (await image(dana, dana.mailboxId, omarsMsg, 0)).status === 404 && hitsTo("?omar") === 0);
check("no session is a 404", (await app.request(mailImagePath(dana.mailboxId, msgId, 0))).status === 404);
const blank = await message(dana.mailboxId, "<p>No pictures here.</p>");
check("a message with no pictures is a 404", (await image(dana, dana.mailboxId, blank, 0)).status === 404);

console.log("\n# per-mailbox limit");
deps.imageGate = new ImageGate({ perMinute: 2 });
const many = await message(dana.mailboxId, [1, 2, 3, 4].map((i) => `<img src="http://img.stub.test:${PORT}/logo.png?r=${i}">`).join(""));
const statuses = [];
for (let i = 0; i < 4; i++) statuses.push((await image(dana, dana.mailboxId, many, i)).status);
check("past the mailbox's limit the route answers 429", statuses.join(",") === "200,200,429,429", statuses.join(","));
check("cache hits do not count against it", (await image(dana, dana.mailboxId, msgId, N("/logo.png"))).status === 200);

console.log("\n# a line, not a refusal");
deps.imageGate = new ImageGate({ perMinute: 40, slots: 2 });
const slowMsg = await message(dana.mailboxId, [1, 2, 3, 4, 5, 6].map((i) => `<img src="http://img.stub.test:${PORT}/slow.png?q=${i}">`).join(""));
const all = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => image(dana, dana.mailboxId, slowMsg, i)));
check("six pictures at once with two slots all come back, none refused", all.every((r) => r.status === 200), all.map((r) => r.status).join(","));
check("never more than two fetched at once", most === 2, `most ${most}`);

console.log("\n# one fetch for one picture");
const dupMsg = await message(dana.mailboxId, `<img src="http://img.stub.test:${PORT}/slow.png?dup"><img src="http://img.stub.test:${PORT}/slow.png?dup">`);
const dup = await Promise.all([image(dana, dana.mailboxId, dupMsg, 0), image(dana, dana.mailboxId, dupMsg, 0), image(dana, dana.mailboxId, dupMsg, 1)]);
check("three requests for the same picture make one upstream call", dup.every((r) => r.status === 200) && hitsTo("?dup") === 1, `${hitsTo("?dup")} calls`);

console.log("\n# the sample never touches the network");
const sampleBox = await person("sample");
await db.update(schema.mailboxes).set({ source: "sample" }).where(eq(schema.mailboxes.id, sampleBox.mailboxId));
const sampleMsg = await message(sampleBox.mailboxId, `<img src="http://img.stub.test:${PORT}/logo.png?sample">`);
const sampleRes = await image(sampleBox, sampleBox.mailboxId, sampleMsg, 0);
check("a sample mailbox answers 404 and never calls the host", sampleRes.status === 404 && hitsTo("?sample") === 0);
deps.imageAllowNonLive = true;
check("only the allowance set in code lets it through", (await image(sampleBox, sampleBox.mailboxId, sampleMsg, 0)).status === 200 && hitsTo("?sample") === 1);
deps.imageAllowNonLive = false;

console.log("\n# a mail longer than what is kept");
const pad = "<p>" + "x".repeat(1000) + "</p>";
LONG_HTML.value = `<html><body><img src="http://img.stub.test:${PORT}/logo.png?early">${pad.repeat(396)}<img src="http://img.stub.test:${PORT}/logo.png?edge" width="100" height="40">${pad.repeat(120)}<img src="http://img.stub.test:${PORT}/logo.png?late"></body></html>`;
const longThread = `${dana.mailboxId}:tlong`;
await db.insert(schema.threads).values({ id: longThread, gmailId: "tlong", mailboxId: dana.mailboxId, subject: "Long", lastMessageAt: new Date() });
await db.insert(schema.messages).values({ id: `${dana.mailboxId}:tlong-m1`, gmailId: "tlong-m1", threadId: longThread, mailboxId: dana.mailboxId, fromName: "Acme", fromEmail: "news@acme.example", date: new Date(), subject: "Long", body: "Long" });
const first = await (await app.request(`/api/v1/mailboxes/${dana.mailboxId}/threads/${encodeURIComponent(longThread)}/html`, { headers: { cookie: `remail_sid=${dana.sid}` } })).json() as { html: Record<string, string> };
const handed = first.html[`${dana.mailboxId}:tlong-m1`] ?? "";
const [kept] = await db.select({ html: schema.messages.html }).from(schema.messages).where(eq(schema.messages.id, `${dana.mailboxId}:tlong-m1`));
check("the first open hands the reader exactly what is kept", LONG_HTML.value.length > 400_000 && handed.length === 400_000 && handed === kept?.html, `${LONG_HTML.value.length} sent, ${handed.length} handed, ${kept?.html?.length} kept`);
const readerRefs = mailImageRefs(handed).map((r) => r.url);
check("the reader and the route number the same pictures", readerRefs.length === 2 && readerRefs[1]!.endsWith("?edge"), readerRefs.join(" "));
check("each numbered picture is served, the one past the cut is not numbered", (await image(dana, dana.mailboxId, `${dana.mailboxId}:tlong-m1`, 1)).status === 200 && (await image(dana, dana.mailboxId, `${dana.mailboxId}:tlong-m1`, 2)).status === 404 && hitsTo("?late") === 0);

stub.close();
await pool.end();
const admin = new pg.Client({ connectionString: `${PGURL}/postgres` });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS "${NAME}" WITH (FORCE)`);
await admin.end();
await rm(cacheDir, { recursive: true, force: true });
console.log(`\n${count - failures}/${count} passed`);
if (failures) process.exit(1);

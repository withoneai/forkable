// Mail pictures: the numbering both sides share, the rewrite, the byte sniffer, the address guard and the fetch
// itself against a stub server on 127.0.0.1 (reached only through the test allowance, under a made-up name). No
// internet. Run: pnpm exec tsx scripts/test-images.ts
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BLANK_PIXEL, MAIL_IMAGE_MAX, isPublicAddress, mailImagePath, mailImageRefs, remoteImageUrl, rewriteMailImages, sniffImage } from "../src/mail-images.js";
import { ImageCache, ImageGate, checkImageHop, fetchMailImage } from "../src/image-fetch.js";

let failures = 0;
let count = 0;
function check(name: string, ok: boolean, detail?: string) {
  count++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

// ---- numbering ---------------------------------------------------------------
{
  const html = `<html><head><style>.hero{background:url('https://cdn.example/hero.jpg')} @font-face{src:url(data:font/woff2;base64,AA)}</style></head>
<body background="https://cdn.example/bg.png">
<!-- <img src="https://cdn.example/in-comment.png"> -->
<img src="https://cdn.example/logo.png" width="120" height="40" srcset="https://cdn.example/logo@2x.png 2x">
<img data-src="https://cdn.example/lazy.png" src="cid:part1">
<img src="https://docs.google.com/uc?export=download&amp;id=ABC" alt="sig">
<div style="background-image: url(&quot;https://cdn.example/card.png&quot;)">x</div>
<img src='//cdn.example/proto.png'>
<img src="https://track.example/o.gif" width="1" height="1">
<img src="https://track.example/p.gif" style="width:2px;height:2px">
<img src="javascript:alert(1)"><img src="http://plain.example/a.png">
</body></html>`;
  const refs = mailImageRefs(html);
  const urls = refs.map((r) => r.url);
  check("numbering: document order, <style> first", urls[0] === "https://cdn.example/hero.jpg" && refs[0]!.kind === "style", urls[0]);
  check("numbering: body background attribute", urls[1] === "https://cdn.example/bg.png" && refs[1]!.kind === "background");
  check("numbering: comments are skipped", !urls.some((u) => u.includes("in-comment")));
  check("numbering: img src, not srcset or data-src", urls[2] === "https://cdn.example/logo.png" && !urls.some((u) => u.includes("@2x") || u.includes("lazy")));
  check("numbering: cid and data are not remote", !urls.some((u) => u.startsWith("cid") || u.startsWith("data")));
  check("numbering: entities decoded (Drive link)", urls[3] === "https://docs.google.com/uc?export=download&id=ABC", urls[3]);
  check("numbering: url() in a style attribute", urls[4] === "https://cdn.example/card.png", urls[4]);
  check("numbering: protocol-relative becomes https", urls[5] === "https://cdn.example/proto.png");
  check("numbering: tracking pixels by attribute and by style", refs[6]!.pixel && refs[7]!.pixel && !refs[2]!.pixel);
  check("numbering: javascript: is not a picture, http is", !urls.some((u) => u.startsWith("javascript")) && urls[8] === "http://plain.example/a.png");
  check("numbering: n is the index", refs.every((r, i) => r.n === i));
  check("numbering: same HTML, same numbers", JSON.stringify(mailImageRefs(html)) === JSON.stringify(refs));
  check("numbering: tags inside <style> are not tags", mailImageRefs(`<style>/* <img src="https://x.example/a.png"> */</style>`).length === 0);
  const many = Array.from({ length: MAIL_IMAGE_MAX + 20 }, (_, i) => `<img src="https://x.example/${i}.png">`).join("");
  check("numbering: capped", mailImageRefs(many).length === MAIL_IMAGE_MAX);
  check("remoteImageUrl: tabs and newlines dropped like a browser", remoteImageUrl(" https://x.example/a\n.png ") === "https://x.example/a.png");
  check("remoteImageUrl: refuses other schemes", remoteImageUrl("file:///etc/passwd") === null && remoteImageUrl("ftp://x/a.png") === null);

  // ---- rewrite ------------------------------------------------------------------
  const out = rewriteMailImages(html, (r) => `https://app.example${mailImagePath("mbx_1", "mbx_1:msg", r.n)}`);
  const after = mailImageRefs(out);
  check("rewrite: every remote picture points at the route", after.every((r) => r.url.startsWith("https://app.example/api/v1/mailboxes/mbx_1/messages/mbx_1%3Amsg/images/")), after.map((r) => r.url).join(" "));
  check("rewrite: n stays in place", after.length === refs.length - 2 && after[3]!.url.endsWith("/images/3"), after[3]?.url);
  check("rewrite: tracking pixels become a blank, never the route", (out.match(new RegExp(BLANK_PIXEL.replace(/[+/]/g, "\\$&"), "g")) ?? []).length === 2);
  check("rewrite: the sender's hosts are gone", !/cdn\.example|track\.example|docs\.google|plain\.example/.test(out.replace(/srcset="[^"]*"/, "").replace(/<!--[\s\S]*?-->/g, "").replace(/data-src="[^"]*"/, "")));
  check("rewrite: a replacement with a quote is refused", !rewriteMailImages(`<img src="https://x.example/a.png">`, () => `x" onerror="y`).includes("onerror"));
  check("path: ids are encoded", mailImagePath("a/b", "c?d", 2) === "/api/v1/mailboxes/a%2Fb/messages/c%3Fd/images/2");
}

// ---- sniff --------------------------------------------------------------------------
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
{
  const b = (...x: number[]) => Uint8Array.from(x);
  const s = (t: string) => new TextEncoder().encode(t);
  check("sniff: png", sniffImage(PNG) === "image/png");
  check("sniff: jpeg", sniffImage(b(0xff, 0xd8, 0xff, 0xe0, 0, 0x10)) === "image/jpeg");
  check("sniff: gif", sniffImage(s("GIF89a....")) === "image/gif");
  check("sniff: webp", sniffImage(s("RIFF\0\0\0\0WEBPVP8 ")) === "image/webp");
  check("sniff: avif", sniffImage(Uint8Array.from([0, 0, 0, 0x1c, ...s("ftypavif"), 0, 0, 0, 0, ...s("avifmif1")])) === "image/avif");
  check("sniff: heic is not avif", sniffImage(Uint8Array.from([0, 0, 0, 0x18, ...s("ftypheic"), 0, 0, 0, 0, ...s("mif1heic")])) === null);
  check("sniff: ico", sniffImage(b(0, 0, 1, 0, 1, 0, 16, 16)) === "image/x-icon");
  check("sniff: bmp", sniffImage(s("BM\0\0\0\0\0\0\0\0\0\0\0\0\0\0")) === "image/bmp");
  check("sniff: svg after a declaration and comment", sniffImage(s(`<?xml version="1.0"?>\n<!-- x --><svg xmlns="http://www.w3.org/2000/svg"/>`)) === "image/svg+xml");
  check("sniff: html is not an image", sniffImage(s("<!doctype html><html><body>403</body></html>")) === null);
  check("sniff: html that mentions svg is not an image", sniffImage(s("<html><svg></svg></html>")) === null);
  check("sniff: empty", sniffImage(new Uint8Array()) === null);
}

// ---- addresses ----------------------------------------------------------------------
{
  const no = ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1",
    "::1", "::", "fe80::1", "fc00::1", "fd12::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2001:db8::1", "2002:0a00:0001::1", "2001:0:1::1", "nonsense", ""];
  const yes = ["8.8.8.8", "142.250.80.46", "2607:f8b0:4005:80a::200e", "2002:0808:0808::1"];
  check("public: private, loopback, link-local, CGNAT, multicast and v6 forms refused", no.every((a) => !isPublicAddress(a)), no.filter(isPublicAddress).join(","));
  check("public: real public addresses pass", yes.every(isPublicAddress), yes.filter((a) => !isPublicAddress(a)).join(","));
  const r = (map: Record<string, string[]>) => async (h: string) => map[h] ?? [];
  check("hop: a name that resolves to 127.0.0.1 is refused", "problem" in (await checkImageHop("https://evil.example/a.png", { resolve: r({ "evil.example": ["127.0.0.1"] }) })));
  check("hop: one private answer among public ones is refused", "problem" in (await checkImageHop("https://mixed.example/a.png", { resolve: r({ "mixed.example": ["8.8.8.8", "10.0.0.5"] }) })));
  check("hop: an IP literal inside is refused", "problem" in (await checkImageHop("http://169.254.169.254/latest", {})));
  check("hop: credentials refused", "problem" in (await checkImageHop("https://u:p@x.example/a.png", { resolve: r({ "x.example": ["8.8.8.8"] }) })));
  check("hop: other schemes refused", "problem" in (await checkImageHop("file:///etc/passwd", {})));
  check("hop: the allowance names a host, not an address", "problem" in (await checkImageHop("http://evil.example/a.png", { resolve: r({ "evil.example": ["127.0.0.1"] }), allowAddress: (h, a) => h === "stub.test" && a === "127.0.0.1" })));
  const ok = await checkImageHop("http://stub.test/a.png", { resolve: r({ "stub.test": ["127.0.0.1"] }), allowAddress: (h, a) => h === "stub.test" && a === "127.0.0.1" });
  check("hop: the allowance lets the stub through", !("problem" in ok) && ok.addrs[0] === "127.0.0.1");
}

// ---- fetch against a stub -----------------------------------------------------------
{
  const hits: string[] = [];
  const seenHeaders: Record<string, string | undefined>[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    hits.push(req.url ?? "");
    seenHeaders.push({ cookie: req.headers.cookie, referer: req.headers.referer, authorization: req.headers.authorization, dest: req.headers["sec-fetch-dest"] as string | undefined, host: req.headers.host });
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname === "/a.png") { res.writeHead(200, { "content-type": "text/plain" }); res.end(PNG); return; }
    if (u.pathname === "/r") { const k = Number(u.searchParams.get("k") ?? 0); res.writeHead(302, { location: k > 0 ? `/r?k=${k - 1}` : "/a.png" }); res.end(); return; }
    if (u.pathname === "/private") { res.writeHead(302, { location: "http://10.0.0.1/a.png" }); res.end(); return; }
    if (u.pathname === "/html") { res.writeHead(200, { "content-type": "image/png" }); res.end("<html>not a picture</html>"); return; }
    if (u.pathname === "/big") { res.writeHead(200, { "content-type": "image/png" }); const chunk = Buffer.alloc(64 * 1024); PNG.forEach((v, i) => (chunk[i] = v)); let n = 0; const push = () => { while (n < 40) { n++; if (!res.write(chunk)) return res.once("drain", push); } res.end(); }; push(); return; }
    if (u.pathname === "/slow") { setTimeout(() => { res.writeHead(200); res.end(PNG); }, 3000); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  const io = { resolve: async (h: string) => (h === "stub.test" ? ["127.0.0.1"] : h === "evil.example" ? ["127.0.0.1"] : []), allowAddress: (h: string, a: string) => h === "stub.test" && a === "127.0.0.1" };
  const base = `http://stub.test:${port}`;

  const a = await fetchMailImage(`${base}/a.png`, io);
  check("fetch: a png, typed by its bytes not its header", a.ok && a.type === "image/png", JSON.stringify(a.ok ? a.type : a));
  check("fetch: no cookie, no referer, no authorization; asks like a tab", seenHeaders.at(-1)!.cookie === undefined && seenHeaders.at(-1)!.referer === undefined && seenHeaders.at(-1)!.authorization === undefined && seenHeaders.at(-1)!.dest === "document");
  check("fetch: Host keeps the real name", seenHeaders.at(-1)!.host === `stub.test:${port}`);
  const chain = await fetchMailImage(`${base}/r?k=3`, io);
  check("fetch: a redirect chain of 4 is followed", chain.ok);
  const long = await fetchMailImage(`${base}/r?k=5`, io);
  check("fetch: more than 5 redirects stops", !long.ok && long.reason === "too many redirects", long.ok ? "" : long.reason);
  const before = hits.length;
  const priv = await fetchMailImage(`${base}/private`, io);
  check("fetch: a redirect to a private address is refused before it is called", !priv.ok && /private/.test(priv.reason) && hits.length === before + 1, priv.ok ? "" : priv.reason);
  const evil = await fetchMailImage(`http://evil.example:${port}/a.png`, io);
  check("fetch: a name that resolves to 127.0.0.1 is refused", !evil.ok && /private/.test(evil.reason));
  check("fetch: not an image", !(await fetchMailImage(`${base}/html`, io)).ok);
  const big = await fetchMailImage(`${base}/big`, { ...io, maxBytes: 1024 * 1024 });
  check("fetch: an oversize body is cut off", !big.ok && big.reason === "too large");
  const slow = await fetchMailImage(`${base}/slow`, { ...io, timeoutMs: 300 });
  check("fetch: a slow host times out", !slow.ok && slow.reason === "took too long", slow.ok ? "" : slow.reason);
  check("fetch: a 404 is a refusal", !(await fetchMailImage(`${base}/nothing`, io)).ok);

  // ---- cache and limit --------------------------------------------------------------
  const dir = await mkdtemp(join(tmpdir(), "remail-img-"));
  const cache = new ImageCache(dir, 4096);
  check("cache: empty at first", (await cache.get(`${base}/a.png`)) === null);
  await cache.put(`${base}/a.png`, PNG);
  const got = await cache.get(`${base}/a.png`);
  check("cache: a stored picture comes back typed", !!got && got !== "miss" && got.type === "image/png");
  cache.rememberMiss(`${base}/gone.png`);
  check("cache: a miss is remembered", (await cache.get(`${base}/gone.png`)) === "miss");
  for (let i = 0; i < 40; i++) await cache.put(`${base}/${i}.png`, PNG);
  const { readdir } = await import("node:fs/promises");
  check("cache: stays under its size", (await readdir(dir)).length * PNG.length <= 4096);
  await rm(dir, { recursive: true, force: true });
  // ---- the gate: a line, not a refusal ------------------------------------------------
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const okResult = { ok: true, type: "image/png", bytes: PNG, finalUrl: "x" } as const;
  {
    const gate = new ImageGate({ slots: 2, perMinute: 1000 });
    let live = 0, most = 0, done = 0;
    const jobs = Array.from({ length: 12 }, (_, i) => gate.run(`k${i}`, "m", async () => { live++; most = Math.max(most, live); await sleep(15); live--; done++; return okResult; }));
    const results = await Promise.all(jobs);
    check("gate: never more than the cap at once", most === 2, `most ${most}`);
    check("gate: everything that waited in line completes", done === 12 && results.every((r) => r !== "limited" && r.ok));
    check("gate: nothing left running or waiting", JSON.stringify(gate.stats()) === JSON.stringify({ running: 0, waiting: 0, inflight: 0 }));
  }
  {
    const gate = new ImageGate({ slots: 1 });
    const a = (await gate.acquire())!;
    const order: string[] = [];
    const b = gate.acquire().then((r) => { order.push("b"); return r; });
    a();
    // A newcomer in the same tick as the release must not take the slot from the one already waiting.
    const c = gate.acquire().then((r) => { order.push("c"); return r; });
    check("gate: a freed slot goes to the one waiting, the cap holds", gate.stats().running === 1 && gate.stats().waiting === 1);
    (await b)!();
    (await c)!();
    check("gate: first in, first out", order.join("") === "bc" && gate.stats().running === 0);
    a();
    check("gate: releasing twice does nothing", gate.stats().running === 0);
  }
  {
    const gate = new ImageGate({ slots: 1, maxWaitMs: 40 });
    const held = (await gate.acquire())!;
    check("gate: a wait past maxWaitMs is refused, not held for ever", (await gate.acquire()) === null && gate.stats().waiting === 0);
    held();
  }
  {
    const gate = new ImageGate({ perMinute: 2 });
    let calls = 0;
    const work = async () => { calls++; await sleep(20); return okResult; };
    const [x, y, z] = await Promise.all([gate.run("same", "m", work), gate.run("same", "m", work), gate.run("same", "m", work)]);
    check("gate: three readers of one picture share one fetch", calls === 1 && [x, y, z].every((r) => r !== "limited" && r.ok));
    check("gate: and it counts once against the minute", (await gate.run("b", "m", work)) !== "limited" && (await gate.run("c", "m", work)) === "limited");
    check("gate: the minute is per mailbox", (await gate.run("c", "other", work)) !== "limited");
  }
  server.close();
}

console.log(`\n${count - failures}/${count} passed`);
if (failures) process.exit(1);

// E-34: import-by-URL reaches public addresses only, written any way, and the checked
// address is the one it connects to. No network: names resolve through a stub.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fetchPublic, isPrivateAddress } from "../src/net-guard.js";
import { fetchPackUrl } from "../src/profile/share.js";

const hostOf = (url: string) => new URL(url).hostname;

describe("public addresses only (E-34)", () => {
  it("catches every way to write a private address", () => {
    const blocked = [
      "https://127.0.0.1/", "https://0x7f000001/", "https://2130706433/", "https://0177.0.0.1/", "https://127.1/",
      "https://[::1]/", "https://[::]/", "https://[::ffff:7f00:1]/", "https://[::ffff:127.0.0.1]/", "https://[::127.0.0.1]/",
      "https://[0:0:0:0:0:ffff:7f00:1]/", "https://[64:ff9b::7f00:1]/", "https://[64:ff9b::a9fe:a9fe]/", "https://[2002:7f00:1::]/",
      "https://[2001::1]/", "https://[fd00::1]/", "https://[fc12::1]/", "https://[fe80::1]/", "https://[ff02::1]/",
      "https://169.254.169.254/", "https://10.0.0.1/", "https://172.16.0.1/", "https://172.31.255.255/", "https://192.168.1.1/",
      "https://100.64.0.1/", "https://100.127.255.254/", "https://198.18.0.1/", "https://198.19.255.1/", "https://0.0.0.0/",
      "https://224.0.0.1/", "https://255.255.255.255/", "https://[::ffff:a9fe:a9fe]/", "https://[::ffff:10.0.0.1]/",
    ];
    for (const u of blocked) assert.equal(isPrivateAddress(hostOf(u)), true, `${u} -> ${hostOf(u)} should be private`);
    for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:808:808::1"]) {
      assert.equal(isPrivateAddress(ip), false, `${ip} is public`);
    }
    assert.equal(isPrivateAddress("not-an-ip"), true, "what cannot be parsed is refused");
  });

  it("refuses the bypass forms through fetchPackUrl, before any connection", async () => {
    for (const u of ["https://[::ffff:7f00:1]:52397/", "https://[::ffff:127.0.0.1]/", "https://[::127.0.0.1]/", "https://[64:ff9b::7f00:1]/", "https://198.18.0.1/", "https://0x7f000001/"]) {
      await assert.rejects(fetchPackUrl(u), /public internet/, u);
    }
    await assert.rejects(fetchPackUrl("http://example.com/pack.json"), /https/);
  });

  it("refuses a name when any of its addresses is private (rebinding), and looks it up once", async () => {
    let lookups = 0;
    const resolve = async () => { lookups++; return ["93.184.216.34", "127.0.0.1"]; };
    await assert.rejects(fetchPackUrl("https://rebind.example/pack.json", { resolve }), /public internet/);
    assert.equal(lookups, 1);
    const nip = async () => ["127.0.0.1"];
    await assert.rejects(fetchPackUrl("https://127.0.0.1.nip.io/pack.json", { resolve: nip }), /public internet/);
  });

  it("connects to the address it checked, with the real name for TLS, and never follows a redirect", async () => {
    const dir = mkdtempSync(join(tmpdir(), "search-net-guard-"));
    try {
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "1", "-subj", "/CN=pack.test", "-addext", "subjectAltName=DNS:pack.test"], { stdio: "ignore" });
      const cert = readFileSync(join(dir, "c.pem"), "utf8");
      let sni = "";
      const srv = createServer({ key: readFileSync(join(dir, "k.pem")), cert }, (req, res) => {
        sni = (req.socket as unknown as { servername?: string }).servername ?? "";
        if (req.url === "/move") { res.writeHead(302, { location: "https://127.0.0.1/secret" }); res.end(); return; }
        res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}');
      });
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
      const port = (srv.address() as { port: number }).port;
      let lookups = 0;
      // pack.test does not exist in DNS, so a 200 proves the connection used the checked answer
      const resolve = async () => { lookups++; return ["127.0.0.1"]; };
      const opts = { timeoutMs: 3000, maxBytes: 1000, resolve, testAllow: (ip: string) => ip === "127.0.0.1", ca: cert };
      const ok = await fetchPublic(new URL(`https://pack.test:${port}/pack.json`), opts);
      assert.equal(ok.status, 200);
      assert.equal(ok.body.toString(), '{"ok":true}');
      assert.equal(sni, "pack.test");
      assert.equal(lookups, 1);
      const moved = await fetchPublic(new URL(`https://pack.test:${port}/move`), opts);
      assert.equal(moved.status, 302, "returned, not followed");
      const small = await fetchPublic(new URL(`https://pack.test:${port}/pack.json`), { ...opts, maxBytes: 4 });
      assert.equal(small.tooBig, true);
      assert.equal(lookups, 3, "exactly one lookup per fetch");
      srv.closeAllConnections(); srv.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

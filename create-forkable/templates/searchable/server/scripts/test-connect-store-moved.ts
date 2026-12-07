// A home that moved from ~/.search to ~/.searchable still finds its Keychain entries (they carry the old folder's id).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectStore, type SecurityRunner } from "../src/connect-store.js";

const base = mkdtempSync(join(tmpdir(), "cs-moved-"));
const home = join(base, ".searchable");
mkdirSync(home);
const id = (h: string) => createHash("sha1").update(h).digest("hex").slice(0, 10);
const oldAcc = `${id(join(base, ".search"))}/ONE_CLIENT_SECRET`;
const newAcc = `${id(home)}/ONE_CLIENT_SECRET`;
const chain = new Map<string, string>([[oldAcc, "b64:" + Buffer.from("s3cret").toString("base64")]]);
const security: SecurityRunner = async (args, stdin) => {
  if (args[0] === "find-generic-password") { const v = chain.get(args[4]!); return v ? { code: 0, stdout: v + "\n" } : { code: 44, stdout: "" }; }
  if (args[0] === "-i") { const m = /-a "([^"]+)".*-w "([^"]+)"/.exec(stdin ?? ""); if (m) chain.set(m[1]!, m[2]!); return { code: 0, stdout: "" }; }
  if (args[0] === "delete-generic-password") { chain.delete(args[4]!); return { code: 0, stdout: "" }; }
  return { code: 1, stdout: "" };
};
writeFileSync(join(home, "connect.json"), JSON.stringify({ version: 1, values: { ONE_CLIENT_SECRET: { where: "keychain", updatedAt: new Date().toISOString(), hint: "cret" } } }));
const store = new ConnectStore(home, "keychain", security);
const got = await (store as unknown as { keychainGet(n: string): Promise<string | null> }).keychainGet("ONE_CLIENT_SECRET");
assert.equal(got, "s3cret", "the old folder's entry answers");
assert.ok(chain.has(newAcc), "and is copied under the new folder's id");
const other = new ConnectStore(join(base, "elsewhere"), "keychain", security);
assert.equal(await (other as unknown as { keychainGet(n: string): Promise<string | null> }).keychainGet("ONE_CLIENT_SECRET"), null, "another home never borrows it");
console.log("connect store, moved home: 3 passed");

// Pod settings: an env var wins, a missing one is read from the secret folder (old file name included).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPodSecrets } from "../src/pod.js";

const dir = mkdtempSync(join(tmpdir(), "pod-env-"));
mkdirSync(join(dir, "searchable"));
writeFileSync(join(dir, "searchable", "ONE_CLIENT_ID"), "from-file\n");
writeFileSync(join(dir, "searchable", "ONE_CONNECT_KEY"), "key-file");
writeFileSync(join(dir, "searchable", "SEARCH_PUBLIC_URL"), "https://old.example");

const files = readPodSecrets(dir, {});
assert.equal(files.ONE_CLIENT_ID, "from-file");
assert.equal(files.SEARCHABLE_PUBLIC_URL, "https://old.example", "a file under the old name is read");
assert.equal(files.ONE_CONNECT_USER_REFERENCE, undefined);

const mixed = readPodSecrets(dir, { ONE_CLIENT_ID: "from-env", ONE_CONNECT_USER_REFERENCE: " cu_abc ", SEARCHABLE_PUBLIC_URL: "https://new.example" });
assert.equal(mixed.ONE_CLIENT_ID, "from-env", "an env var wins over a file");
assert.equal(mixed.ONE_CONNECT_KEY, "key-file");
assert.equal(mixed.ONE_CONNECT_USER_REFERENCE, "cu_abc");
assert.equal(mixed.SEARCHABLE_PUBLIC_URL, "https://new.example");

const envOnly = readPodSecrets(join(dir, "missing"), { ONE_CLIENT_ID: "a", ONE_CONNECT_KEY: "b", ONE_CONNECT_USER_REFERENCE: "cu_c" });
assert.deepEqual(envOnly, { ONE_CLIENT_ID: "a", ONE_CONNECT_KEY: "b", ONE_CONNECT_USER_REFERENCE: "cu_c" }, "no secret folder at all is fine");
console.log("pod env: 8 checks passed");

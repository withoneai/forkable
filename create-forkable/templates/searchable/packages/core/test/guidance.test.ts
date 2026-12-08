// What to try next (audit A-24, the envelope's `suggestion`): a pure part (the closest
// word, the swap that leaves filters alone) and a database part on the Acme sample.
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import type { EngineCtx } from "../src/ctx.js";
import { runDemo, DEMO_USER } from "../src/sample/demo.js";
import { hybridSearch } from "../src/search/hybrid.js";
import { closestWord, editDistance, replaceWords } from "../src/search/guidance.js";
import { SAMPLE_SETTINGS } from "../src/settings.js";
import { testDb } from "./helpers.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("guidance: the pure parts", () => {
  const words = new Map([["globex", 40], ["renewal", 12], ["remote", 2], ["initech", 20], ["pilot", 9], ["umbrella", 15]]);
  it("edit distance counts a swap of neighbours as one", () => {
    assert.equal(editDistance("globx", "globex"), 1);
    assert.equal(editDistance("renwal", "renewal"), 1);
    assert.equal(editDistance("intiech", "initech"), 1);
  });
  it("finds the person's own word within one or two edits", () => {
    assert.equal(closestWord("globx", words), "globex");
    assert.equal(closestWord("renwal", words), "renewal");
    assert.equal(closestWord("umbrela", words), "umbrella");
    assert.equal(closestWord("zzqxv", words), null);
  });
  it("never offers a word cut short or a one-off fragment (round 2, N6)", () => {
    const w = new Map([["abou", 1], ["abou7", 1], ["whats", 1], ["about", 1]]);
    assert.equal(closestWord("abouts", w), null, "abou is about cut short, and seen once");
    assert.equal(closestWord("whatz", new Map([["whats", 1]])), null, "a word seen once is not offered");
    assert.equal(closestWord("globexx", new Map([["globex", 3]])), null, "never a shorter prefix of the word");
  });
  it("never offers a short word with a different first letter", () => {
    assert.equal(closestWord("xlobe", new Map([["globe", 3]])), null);
  });
  it("swaps whole words and leaves filters and punctuation alone", () => {
    const swaps = new Map([["globx", "globex"], ["renwal", "renewal"]]);
    assert.equal(replaceWords("globx renwal", swaps), "globex renewal");
    assert.equal(replaceWords("from:globx Globx, renwal?", swaps), "from:globx globex, renewal?");
    assert.equal(replaceWords('"globx" type:deal', swaps), '"globex" type:deal');
  });
});

describe("guidance on the Acme sample", () => {
  let b: Awaited<ReturnType<typeof testDb>>;
  let ctx: EngineCtx;
  const search = (q: string, extra: Record<string, unknown> = {}) => hybridSearch(ctx, DEMO_USER, { q, limit: 5, tz: "UTC", ...extra });
  before(async () => {
    b = await testDb("guidance");
    ctx = { db: b.db, oneConnect: null, capability: b.capability, transport: null, settingsFor: async () => SAMPLE_SETTINGS, emit() {}, log() {}, now: () => new Date() };
    const r = await runDemo({ db: b.db, capability: b.capability, root: ROOT, database: { kind: "embedded", version: b.serverVersion, port: b.port } }, () => {});
    assert.deepEqual(r.failures, []);
  });
  after(async () => { await b.done(); });

  it("a misspelt query: did you mean the person's own words, and that search finds something", async () => {
    const r = await search("globx renwal");
    assert.equal(r.suggestion?.kind, "spelling");
    assert.equal(r.suggestion?.query, "globex renewal");
    assert.ok((r.suggestion?.n ?? 0) > 0);
    assert.match(r.suggestion!.text, /"globex" for "globx"/);
  });
  it("a typo next to a right word still gets the spelling (the OR fallback found something)", async () => {
    const r = await search("initech pilto");
    assert.equal(r.suggestion?.kind, "spelling");
    assert.equal(r.suggestion?.query, "initech pilot");
  });
  it("filters stay as typed when a word is fixed", async () => {
    const r = await search("umbrela type:deal");
    assert.equal(r.suggestion?.query, "umbrella type:deal");
  });
  it("common words are never 'corrected' (round 2, N6)", async () => {
    for (const q of ["what about your globex renewal", "whats the pilot about"]) {
      const r = await hybridSearch(ctx, DEMO_USER, { q, limit: 5 });
      assert.notEqual(r.suggestion?.kind, "spelling", `${q}: ${r.suggestion?.text}`);
    }
  });
  it("a search that works needs no suggestion", async () => {
    const r = await search("globex renewal");
    assert.equal(r.suggestion ?? null, null);
  });
  it("a time window that is too narrow says how many there are without it", async () => {
    const r = await search("globex", { since: "2020-01-01", until: "2020-02-01" });
    assert.equal(r.total, 0);
    assert.equal(r.suggestion?.kind, "widen_time");
    assert.ok((r.suggestion?.n ?? 0) > 0);
  });
  it("a typed time filter that is too narrow is taken out of the suggested query", async () => {
    const r = await search("globex before:2020-01-01");
    assert.equal(r.suggestion?.kind, "widen_time");
    assert.equal(r.suggestion?.query, "globex");
  });
  it("words nothing holds and no close word: plain next steps, no query", async () => {
    const r = await search("zzqxv qqwwee");
    assert.equal(r.total, 0);
    assert.equal(r.suggestion?.kind, "no_match");
    assert.equal(r.suggestion?.query, null);
  });
  it("A-07: group conversation makes one chat one row, and says how many messages it stands for", async () => {
    const each = await search("umbrella pricing", { limit: 50 });
    const conv = await search("umbrella pricing", { limit: 50, group: "conversation" });
    const chat = (r: typeof each) => r.results.filter((x) => x.kind === "message" && x.title === "Umbrella pricing");
    // the default already folds one chat's messages of one day (consolidation C-14): count messages, not rows
    const msgs = (r: typeof each) => chat(r).reduce((n, x) => n + x.groupCount, 0);
    assert.ok(msgs(each) > 3);
    assert.equal(chat(conv).length, 1);
    assert.equal(chat(conv)[0]!.groupCount, msgs(each));
    assert.equal(conv.total, each.total - chat(each).length + 1 - (each.results.filter((x) => x.kind === "message" && x.title !== "Umbrella pricing").length - conv.results.filter((x) => x.kind === "message" && x.title !== "Umbrella pricing").length));
  });
});

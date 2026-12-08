// B4: fetch said "Messages: 8" and showed 5. A message whose own text is empty once quoted mail is
// stripped (a pure forward that starts with "From: ... Sent: ...") was dropped by messageUnits. Every
// message comes back now, an empty one with text "", so a thread reads with its real count.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { messageUnits } from "../src/engine/chunk.js";

const pack = JSON.parse(readFileSync(new URL("../../../profiles/gmail/pack.json", import.meta.url), "utf8"));
const profile = pack.profiles[0];
const b64 = (s: string) => Buffer.from(s).toString("base64url");
const msg = (id: string, from: string, at: string, plain: string) => ({
  id, threadId: "t1", internalDate: String(Date.parse(at)), labelIds: ["INBOX"],
  payload: { mimeType: "multipart/alternative", headers: [{ name: "From", value: from }, { name: "Subject", value: "Acme pilot" }], parts: [{ mimeType: "text/plain", body: { size: plain.length, data: b64(plain) } }] },
});

describe("messageUnits keeps every message of a thread (B4)", () => {
  it("a forward with no text of its own still counts, with empty text", () => {
    const detail = { id: "t1", messages: [
      msg("m1", "Priya Shah <priya@globex.com>", "2026-11-02T09:00:00Z", "Hi Dana,\n\nCan we move the pilot review?\n\nPriya"),
      msg("m2", "Dana Oyelaran <dana@acme.com>", "2026-11-02T10:00:00Z", "\r\n\r\nFrom: Priya Shah <priya@globex.com>\r\nSent: Monday, 2 November 2026 09:00\r\nTo: Dana\r\nSubject: Acme pilot\r\n\r\nHi Dana, can we move the pilot review?"),
      msg("m3", "Sam Okafor <sam@acme.com>", "2026-11-02T11:00:00Z", "Thursday works for us.\n\nSam"),
    ] };
    const item = { externalId: "t1", kind: "email_thread", title: "Acme pilot", body: "", snippet: null, occurredAt: "2026-11-02T11:00:00Z", updatedAt: null, url: null, container: null, groupKey: null, status: null, labels: [], facets: { messageCount: 3 }, refs: [], is: null, deleted: false } as never;
    const units = messageUnits(item, profile, { item: { id: "t1" }, detail, fetchedAt: "2026-11-02T12:00:00Z" } as never, { account: {}, settings: {}, now: new Date("2026-11-03T00:00:00Z"), selfAddresses: [] } as never);
    assert.equal(units.length, 3, "all three messages, the forward too");
    assert.equal(units[1]!.text, "", "the forward has no text of its own");
    assert.match(units[1]!.from ?? "", /Dana Oyelaran/);
    assert.ok(units[1]!.at, "and keeps its time");
    assert.match(units[2]!.text, /Thursday works/);
  });
});

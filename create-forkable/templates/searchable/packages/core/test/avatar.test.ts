// A person record's picture (entities.is.avatar): Slack's people keep theirs, and only https gets through.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { SearchProfile } from "../src/contract.js";
import { normalize } from "../src/engine/normalize.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const pack = JSON.parse(readFileSync(join(root, "profiles/slack/pack.json"), "utf8")) as { profiles: SearchProfile[] };
const users = pack.profiles.find((p) => (p as { id?: string }).id === "slack.users")!;
const env = { account: { url: "https://acme.slack.com/" }, settings: {}, now: new Date("2026-12-10T08:00:00Z"), selfAddresses: [] };
const user = (profile: Record<string, unknown>) => normalize(users, { item: { id: "U01DANA", name: "dana", updated: 1765353600, profile: { real_name: "Dana Reyes", email: "dana@acme.example", ...profile } }, fetchedAt: "2026-12-10T08:00:00Z" }, env);

describe("person pictures", () => {
  it("a Slack person keeps the largest picture Slack gives", () => {
    const n = user({ image_48: "https://avatars.slack-edge.example/U01DANA_48.png", image_192: "https://avatars.slack-edge.example/U01DANA_192.png" });
    assert.equal(n.is?.avatarUrl, "https://avatars.slack-edge.example/U01DANA_192.png");
  });
  it("falls back to a smaller one", () => {
    assert.equal(user({ image_48: "https://avatars.slack-edge.example/U01DANA_48.png" }).is?.avatarUrl, "https://avatars.slack-edge.example/U01DANA_48.png");
  });
  it("keeps nothing that is not https", () => {
    for (const bad of ["http://x.example/a.png", "javascript:alert(1)", "data:image/png;base64,AAAA", "https://x.example/a b.png"]) {
      assert.equal(user({ image_192: bad }).is?.avatarUrl, undefined, bad);
    }
  });
  it("a person with no picture has none", () => {
    assert.equal(user({}).is?.avatarUrl, undefined);
  });
});

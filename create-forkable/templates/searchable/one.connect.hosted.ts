import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConnectApp } from "@withone/connect/config";

// The Searchable Connect app One runs for hosted Searchable (Cloud agents): ONE app,
// one connect user per person. Unlike one.connect.ts (a fork's own app, which
// asks for everything), it asks for exactly the actions Searchable calls, from
// connect.manifest.json: each source's read actions (some reads are POSTs,
// such as Notion and HubSpot search) and the AI services. Nothing that writes.
//
//   one connect create --config one.connect.hosted.ts --env <file>
//
// SEARCHABLE_CONNECT_APP_NAME and SEARCHABLE_CONNECT_REDIRECT_URIS (comma separated)
// name a test app and its return addresses; the defaults are production's.

interface ManifestAction {
  platform: string;
  actionId?: string;
  grant?: boolean;
}

const here = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(readFileSync(resolve(here, "connect.manifest.json"), "utf8")) as { actions: ManifestAction[] };

// SEARCHABLE_CONNECT_SKIP (comma separated) leaves a tool out, e.g. one whose
// pack still names actions One has since replaced.
const skip = new Set((process.env.SEARCHABLE_CONNECT_SKIP ?? "").split(",").map((p) => p.trim()).filter(Boolean));

const byPlatform = new Map<string, string[]>();
for (const a of manifest.actions) {
  if (a.grant === false || !a.actionId?.startsWith("conn_mod_def::") || skip.has(a.platform)) continue;
  byPlatform.set(a.platform, [...(byPlatform.get(a.platform) ?? []), a.actionId]);
}
const ask = Object.fromEntries(
  [...byPlatform].map(([platform, actions]) => [platform, { access: "custom" as const, actions: actions as [string, ...string[]] }]),
);

const redirectUris = (process.env.SEARCHABLE_CONNECT_REDIRECT_URIS ?? "https://app.withone.ai/api/search-agent/connect/callback")
  .split(",")
  .map((u) => u.trim())
  .filter(Boolean);

export default defineConnectApp({
  name: process.env.SEARCHABLE_CONNECT_APP_NAME ?? "Searchable",
  reason: "Searchable keeps a private index of your mail, messages, docs and issues so you can find anything from one box. It only reads.",
  homepageUrl: "https://withone.ai",
  logoUrl: "https://pub-6fe8ebddc11f4e8cb27fee4200b5bec8.r2.dev/forkable/search/icon-512.png",
  redirectUris,
  branding: { panelColor: "#0B0C0A", buttonColor: "#447D5D" },
  ask: ask as never,
});

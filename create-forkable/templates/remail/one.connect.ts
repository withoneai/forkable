import { readFileSync } from "node:fs";
import { defineConnectApp } from "@withone/connect/config";

// Remail's Connect app as code. `pnpm connect` runs `one connect create` on it:
// you approve the app in the browser, and the CLI writes its ids to .env.
//
// The ask comes from connect.manifest.json, so the app asks for exactly what
// the code calls. Entries with "grant": false (the declined, 403 checks) and
// One's own scopes (platform "one") are left out. Remail still asks for
// user:profile:read in code (server/src/connect.ts), since this file has no
// field for One's own scopes.
type Entry = { platform: string; actionId: string; grant?: boolean };
const manifest = JSON.parse(readFileSync(new URL("./connect.manifest.json", import.meta.url), "utf8")) as { actions: Entry[] };
const ask: Record<string, { access: "custom"; actions: [string, ...string[]] }> = {};
for (const a of manifest.actions) {
  if (a.platform === "one" || a.grant === false) continue;
  (ask[a.platform] ??= { access: "custom", actions: [] as unknown as [string] }).actions.push(a.actionId);
}

export default defineConnectApp({
  name: "Remail",
  reason: "Remail sorts your mail by your VIPs and goals and drafts replies you send yourself.",
  homepageUrl: "https://remail.forkable.dev",
  logoUrl: "https://remail.forkable.dev/apple-touch-icon.png",
  // Local mode pins this port (server/src/config.ts), so the redirect never floats.
  redirectUris: ["http://localhost:51789/api/one/callback"],
  // Near black: the accent never goes on white.
  branding: { panelColor: "#0A0A0A", buttonColor: "#0A0A0A" },
  ask,
});

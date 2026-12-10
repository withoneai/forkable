import { defineConnectApp } from "@withone/connect/config";

// Searchable's own Connect app, the one every fork signs people in on by default.
// `pnpm connect` here runs `one connect create` on it: you approve it in the
// browser, and the CLI writes its ids to .env in this folder. Its client secret is
// shown once on that page and goes only to the Worker
// (`npx wrangler secret put ONE_CLIENT_SECRET`). The app runs in token mode, so the
// connect key shown there is not used.
//
// A fork that wants its own app runs `pnpm connect` at the repo root instead.
export default defineConnectApp({
  name: "Searchable",
  reason: "Searchable indexes the tools you connect so you can find anything and ask about it. It only reads.",
  homepageUrl: "https://searchable.forkable.dev",
  logoUrl: "https://searchable.forkable.dev/apple-touch-icon.png",
  // A fork's local server always listens on this port, and sign-in returns to it.
  redirectUris: ["http://localhost:52289/api/one/callback", "http://127.0.0.1:52289/api/one/callback"],
  branding: { panelColor: "#0A0A0A", buttonColor: "#0A0A0A" },
  ask: "everything",
});

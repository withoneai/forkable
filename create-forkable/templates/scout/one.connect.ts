import { defineConnectApp } from "@withone/connect/config";

// Scout's Connect app as code. This file made Scout's own Connect app (the default every copy
// of Scout signs in on, connect-broker/public.json), and `pnpm connect` (or "Create my Connect
// app" on /setup/connect) runs `one connect create` on it to make your own: you approve the app
// in the browser and the CLI writes its ids to .env. Its two secrets are pasted on
// /setup/connect, never in .env.
//
// Scout asks for a named list of apps. Finding and checking leads is read only;
// Gmail, HubSpot and Attio may write, but only when you press Send or Push. Change this list (or set ask: "everything") and run the setup again:
// the engine picks whichever connected app can do each step.
export default defineConnectApp({
  name: "Scout",
  reason: "Scout finds companies that fit your rules, the right person to reach at each and emails you can trust. It sends an email or pushes leads to your CRM only when you press the button.",
  homepageUrl: "http://localhost:52390",
  // Scout's local server always listens on this port, and sign-in returns to it.
  redirectUris: ["http://localhost:52390/api/one/callback", "http://127.0.0.1:52390/api/one/callback"],
  branding: { panelColor: "#0B0C0A", buttonColor: "#447D5D" },
  ask: {
    exa: { access: "read-only" },
    firecrawl: { access: "read-only" },
    apollo: { access: "read-only" },
    hunter: { access: "read-only" },
    "zero-bounce": { access: "read-only" },
    // Writes, each only on your click: send an email you wrote (Send), and push leads (Push).
    gmail: { access: "read-write" },
    hubspot: { access: "read-write" },
    attio: { access: "read-write" },
  },
});

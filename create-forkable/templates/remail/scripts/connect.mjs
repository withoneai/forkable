#!/usr/bin/env node
// pnpm connect: turn on Sign in with One for Remail. It walks you through it:
// installs the One CLI into this project if you don't have it (after
// asking), logs you in, makes (or updates) Remail's Connect app from
// one.connect.ts, which you approve in the browser, then sends you to Remail's
// setup screen for the two secrets the approval page shows once. Remail keeps
// them in your macOS Keychain. They never pass through this script.
// create-forkable runs this right after a fork.
//
//   pnpm connect                  set up, or update the app
//   pnpm connect --no-open        print the approval link instead of opening it
//   pnpm connect --yes            install the One CLI without asking
//
// Plain Node with no dependencies. The shared steps are in ./one-setup.mjs.
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { approveApp, bold, dim, prepareOne, runMain, say } from "./one-setup.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP_NAME = "Remail";
const SETUP_URL = "http://localhost:5180/setup/connect";
const API = `http://127.0.0.1:${process.env.REMAIL_PORT || 51789}/api`;

const argv = process.argv.slice(2).filter((a) => a !== "--");
const flag = (f) => argv.includes(f);
const noOpen = flag("--no-open") || !!process.env.CI;
// What goes on to `one connect create`.
const createArgs = flag("--no-open") ? ["--no-open"] : [];

/** Remail's own view of its Connect setup, or null when the server is not running. */
async function setupStatus() {
  const up = await fetch(`${API}/health`).then((r) => r.ok, () => false);
  if (!up) return null;
  return fetch(`${API}/v1/setup/connect`).then((r) => (r.ok ? r.json() : {}), () => ({}));
}

function openSetup() {
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  spawn(opener, [SETUP_URL], { stdio: "ignore", detached: true, shell: process.platform === "win32" }).on("error", () => {}).unref();
}

// ---- step 4: the two secrets, on Remail's setup screen ---------------------------

async function pasteOnSetupScreen() {
  say("");
  say(bold("4  Paste the two secrets on Remail's setup screen"));
  say("   The approval page showed a client secret and a Connect key, once.");
  say(`   Paste both at ${SETUP_URL}`);
  say("   Remail keeps them in your macOS Keychain. Never paste them in a chat.");
  const status = await setupStatus();
  if (!status) {
    say("");
    say(`   Start Remail first with ${bold("pnpm dev")}, then open that page.`);
    return;
  }
  if (noOpen) return;
  say(dim("   Opening it in your browser."));
  openSetup();
}

// ---- main ------------------------------------------------------------------

runMain(async () => {
  const ready = await prepareOne({
    root: ROOT,
    appName: APP_NAME,
    lastStep: "Paste the two secrets it shows you on Remail's setup screen (kept in your Keychain)",
    onboarding: flag("--onboarding"),
    yes: flag("--yes") || flag("-y"),
  });
  const out = await approveApp({ ...ready, root: ROOT, appName: APP_NAME, createArgs });
  if (out.outcome === "created") return pasteOnSetupScreen();

  // Updated or unchanged: the secrets stay. Ask Remail whether it still needs them.
  const status = await setupStatus();
  if (status?.needsSecrets) return pasteOnSetupScreen();
  say("   Its secrets stay as they are.");
  if (!status) say(`   Not pasted them yet? Start Remail with ${bold("pnpm dev")} and open ${SETUP_URL}`);
});

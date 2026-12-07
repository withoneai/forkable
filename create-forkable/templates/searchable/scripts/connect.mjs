#!/usr/bin/env node
// pnpm connect: turn on Sign in with One for Searchable. It walks you through it:
// installs the One CLI into this project if you don't have it (after
// asking), logs you in, makes (or updates) Searchable's Connect app from
// one.connect.ts, which you approve in the browser, then sends you to
// Searchable's setup screen for the two secrets the approval page shows once.
// The setup screen keeps them in your macOS Keychain. They never pass
// through here. create-forkable runs this right after a fork.
//
//   pnpm connect                 set up, or update the app
//   pnpm connect --no-open       print the approval link instead of opening it
//   pnpm connect --yes           install the One CLI without asking
//
// Other arguments go on to `one connect create`. Plain Node with no
// dependencies. The shared steps are in ./one-setup.mjs.
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { approveApp, bold, nodeSatisfies, prepareOne, runMain, say } from "./one-setup.mjs";
import { serverPort, uiPort } from "./ports.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP_NAME = "Searchable";
const SETUP_URL = `http://localhost:${uiPort()}/setup/connect`;
const HEALTH_URL = `http://127.0.0.1:${serverPort()}/api/health`;

const OWN_FLAGS = new Set(["--onboarding", "--yes", "-y"]);
const argv = process.argv.slice(2).filter((a) => a !== "--");
const flag = (f) => argv.includes(f);
const noOpen = flag("--no-open") || !!process.env.CI;
// What goes on to `one connect create` (--no-open included).
const createArgs = argv.filter((a) => !OWN_FLAGS.has(a));

function openSetup() {
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  spawn(opener, [SETUP_URL], { stdio: "ignore", detached: true, shell: process.platform === "win32" }).on("error", () => {}).unref();
}

// ---- step 4: the two secrets, on Searchable's setup screen ----------------------

async function pasteOnSetupScreen() {
  say("");
  say(bold("4  Paste the two secrets on Searchable's setup screen"));
  say("   The approval page showed a client secret and a Connect key, once.");
  say(`   Paste both at ${SETUP_URL}`);
  say("   Searchable keeps them in your macOS Keychain. Never paste them in a chat.");
  const up = await fetch(HEALTH_URL).then((r) => r.ok, () => false);
  if (!up) {
    say("");
    say(`   Start Searchable first with ${bold("pnpm dev")}, then open that page.`);
    return;
  }
  if (noOpen) return;
  say("   Opening it in your browser.");
  openSetup();
}

// ---- main ------------------------------------------------------------------

// one.connect.ts asks for everything (ask: "everything"), so there is no per-tool list
// to print: each person picks what Searchable may use when they sign in.
const ask = "every tool they have connected in One. Each person picks what Searchable may use and can narrow it, and Searchable only reads";

// The One CLI's own Node range (it refuses anything else). The demo and the app run on
// Node 22.12 or later; only this step needs the newer Node.
const ONE_CLI_NODE = "^22.23.4 || ^24.22.1 || >=26.12.1";

runMain(async () => {
  if (!nodeSatisfies(ONE_CLI_NODE)) {
    say(`pnpm connect needs Node.js ${ONE_CLI_NODE} for the One CLI. This is Node.js ${process.version}.`);
    say("Update Node.js (https://nodejs.org), then run pnpm connect again. The sample keeps working on this Node.");
    process.exitCode = 1;
    return;
  }
  const ready = await prepareOne({
    ask,
    root: ROOT,
    appName: APP_NAME,
    lastStep: "Paste the two secrets it shows you on Searchable's setup screen (kept in your Keychain)",
    onboarding: flag("--onboarding"),
    yes: flag("--yes") || flag("-y"),
  });
  const out = await approveApp({ ...ready, root: ROOT, appName: APP_NAME, createArgs, ask });
  if (out.outcome === "created") return pasteOnSetupScreen();
  say("   Its secrets stay as they are.");
  say(`   If Sign in with One is still off, paste them at ${SETUP_URL}`);
});

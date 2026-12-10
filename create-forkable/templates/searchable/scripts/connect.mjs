#!/usr/bin/env node
// pnpm connect: make your OWN Connect app for Searchable. Optional: a fork already
// signs people in on Searchable's own Connect app (connect-broker/public.json, token
// mode), so nothing is needed before the first sign-in. Your own app is for a
// Searchable that expects real traffic: on the default app every person counts
// against the One plan of the people who run it. It walks you through it:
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
//   pnpm connect --onboarding    what create-forkable runs after a fork: says the fork
//                                already works on Searchable's app and asks first
//
// Other arguments go on to `one connect create`. Plain Node with no
// dependencies. The shared steps are in ./one-setup.mjs.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { approveApp, bold, EXIT_SKIPPED, interactive, nodeSatisfies, prepareOne, runMain, say, SetupStop } from "./one-setup.mjs";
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

/** Searchable's own Connect app, when this copy carries its public values. */
function defaultApp() {
  const file = resolve(ROOT, "connect-broker", "public.json");
  if (!existsSync(file)) return null;
  try {
    const j = JSON.parse(readFileSync(file, "utf8"));
    return typeof j.clientId === "string" && j.clientId && typeof j.brokerUrl === "string" && j.brokerUrl ? j : null;
  } catch { return null; }
}

/** y/N: Enter means no. */
function askNo(text) {
  return new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.question(`${text} [y/N] `, (a) => { rl.close(); done(/^y(es)?$/i.test(a.trim())); });
  });
}

/**
 * Right after a fork: sign-in already works on Searchable's own Connect app, so making
 * your own is a choice, asked once, no by default. Returns true to go on and make it.
 */
async function onboardingChoice() {
  if (!defaultApp() || process.env.SEARCHABLE_CONNECT === "own") return true;
  say("");
  say(bold("Sign in with One already works"));
  say("");
  say("Forkable is made by One (withone.ai). This fork signs people in on");
  say(`${APP_NAME}'s own Connect app, so there is nothing to set up: start it and`);
  say("press Sign in with One. Each person connects their own accounts, picks");
  say("what Searchable may read, and can revoke it any time.");
  say("");
  say("You can also make a Connect app of your own. Do it when you expect real");
  say(`traffic: on ${APP_NAME}'s app every person counts against the One plan of the`);
  say(`people who run it. ${bold("pnpm connect")} makes yours any time.`);
  say("");
  if (!interactive()) throw new SetupStop([`Using ${APP_NAME}'s own Connect app. Run ${bold("pnpm connect")} later to make your own.`], EXIT_SKIPPED);
  if (await askNo("Make your own Connect app now?")) return true;
  throw new SetupStop([`Using ${APP_NAME}'s own Connect app. Run ${bold("pnpm connect")} whenever you want your own.`], EXIT_SKIPPED);
}

runMain(async () => {
  if (flag("--onboarding")) await onboardingChoice();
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

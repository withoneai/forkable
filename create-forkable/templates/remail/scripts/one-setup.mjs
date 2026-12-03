// The guided One setup every Forkable business shares: find the One CLI
// (this project first, then your PATH), offer to install it into this
// project, log in, and make the Connect app from one.connect.ts. Each
// template's scripts/connect.mjs calls it, then does its own last step
// (where the two secrets go).
//
// Plain Node, no dependencies. Copy this file as is into a new template;
// change scripts/connect.mjs instead.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join, resolve } from "node:path";

export const EXIT_SKIPPED = 10;
const CLI_PACKAGE = "@withone/cli";
const MIN_CLI = "2.10.0"; // first version with `one connect create`
// @withone/cli's engines field, used before it is installed. After that
// the installed package.json is read instead.
const CLI_NODE_FALLBACK = "^22.23.4 || ^24.22.1 || >=26.12.1";
const isWin = process.platform === "win32";

// ---- output -----------------------------------------------------------------

const color = process.stderr.isTTY && !process.env.NO_COLOR;
const wrap = (open, close) => (s) => (color ? `\x1b[${open}m${s}\x1b[${close}m` : String(s));
export const bold = wrap(1, 22);
export const dim = wrap(2, 22);
export const say = (s = "") => process.stderr.write(`${s}\n`);

export class SetupStop extends Error {
  constructor(lines, code = 1) {
    super(lines[0]);
    this.lines = lines;
    this.exitCode = code;
  }
}

// ---- prompts ----------------------------------------------------------------

export const interactive = () => Boolean(process.stdin.isTTY && process.stderr.isTTY) && !process.env.CI;

function question(text) {
  return new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.on("SIGINT", () => {
      rl.close();
      process.stderr.write("\n");
      process.exit(130);
    });
    rl.question(text, (answer) => {
      rl.close();
      done(answer.trim());
    });
  });
}

/** Y/n. Enter means yes. */
export async function confirm(text) {
  for (;;) {
    const a = (await question(`${text} ${dim("[Y/n]")} `)).toLowerCase();
    if (a === "" || a === "y" || a === "yes") return true;
    if (a === "n" || a === "no") return false;
    say("  Type y or n.");
  }
}

export const pressEnter = (what) => question(`${what} ${dim("(Enter to continue, Ctrl+C to stop)")} `);

let pipedLines = null;
async function nextPipedLine() {
  if (!pipedLines) {
    let buf = "";
    for await (const chunk of process.stdin) buf += chunk;
    pipedLines = buf.split(/\r?\n/);
  }
  return pipedLines.length ? pipedLines.shift() : "";
}

/** Read a line without echoing it. Nothing typed is ever printed. */
export function askHidden(text) {
  process.stderr.write(text);
  if (!process.stdin.isTTY) return nextPipedLine().then((v) => (process.stderr.write("\n"), v.trim()));
  return new Promise((done) => {
    const stdin = process.stdin;
    let value = "";
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    const finish = (v) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stderr.write("\n");
      done(v.trim());
    };
    const onData = (chunk) => {
      chunk = chunk.replace(/\x1b\[20[01]~/g, ""); // bracketed-paste markers
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish(value);
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          process.stderr.write("\n");
          process.exit(130);
        }
        if (ch === "\u0004") return finish(value);
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else if (ch >= " ") value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

// ---- package manager --------------------------------------------------------

/** npm or pnpm, and how to write "run connect" with it. */
export function packageManager(root) {
  const agent = process.env.npm_config_user_agent ?? "";
  let name = agent.startsWith("pnpm") ? "pnpm" : agent.startsWith("npm") ? "npm" : null;
  if (!name) name = existsSync(join(root, "pnpm-lock.yaml")) || existsSync(join(root, "pnpm-workspace.yaml")) ? "pnpm" : "npm";
  return { name, run: (script) => (name === "pnpm" ? `pnpm ${script}` : `npm run ${script}`) };
}

// ---- versions ---------------------------------------------------------------

const parse = (v) => String(v).replace(/^v/, "").split(/[.+-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
function cmp(a, b) {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** Enough of semver for engines fields: `^x.y.z`, `>=x.y.z`, `||`. */
export function nodeSatisfies(range, version = process.version) {
  return range.split("||").some((part) =>
    part.trim().split(/\s+/).filter(Boolean).every((c) => {
      if (c.startsWith(">=")) return cmp(version, c.slice(2)) >= 0;
      if (c.startsWith("^")) return parse(version)[0] === parse(c.slice(1))[0] && cmp(version, c.slice(1)) >= 0;
      return cmp(version, c) === 0;
    }),
  );
}

// ---- the One CLI ------------------------------------------------------------

function findLocalPackage(root) {
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    const pkg = join(dir, "node_modules", CLI_PACKAGE, "package.json");
    if (existsSync(pkg)) return pkg;
    if (dirname(dir) === dir) return null;
  }
}

/** The One CLI in this project, else on PATH, else null. */
export function findOneCli(root) {
  const pkgPath = findLocalPackage(root);
  if (pkgPath) {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.one;
    if (bin) {
      return {
        where: "project",
        version: pkg.version,
        node: pkg.engines?.node ?? CLI_NODE_FALLBACK,
        cmd: process.execPath,
        pre: [join(dirname(pkgPath), bin)],
        shell: false,
      };
    }
  }
  const r = spawnSync("one", ["--version"], { encoding: "utf8", shell: isWin });
  if (r.error || r.status !== 0) return null;
  const version = (r.stdout.match(/\d+\.\d+\.\d+/) ?? [])[0];
  if (!version) return null;
  return { where: "global", version, node: CLI_NODE_FALLBACK, cmd: "one", pre: [], shell: isWin };
}

export function runOne(cli, args, options = {}) {
  return spawnSync(cli.cmd, [...cli.pre, ...args], { encoding: "utf8", shell: cli.shell, ...options });
}

function lastJson(text) {
  for (const line of String(text ?? "").trim().split("\n").reverse()) {
    const l = line.trim();
    if (!l.startsWith("{")) continue;
    try {
      return JSON.parse(l);
    } catch {}
  }
  return null;
}

/** { user } when logged in, { upgrade } when this Node is too old, else {}. */
export function whoami(cli) {
  const r = runOne(cli, ["--agent", "whoami"]);
  const out = lastJson(r.stdout) ?? lastJson(r.stderr) ?? {};
  if (out.code === "NODE_UPGRADE_REQUIRED") return { upgrade: out.upgrade ?? `Node.js ${out.requiredNode ?? "newer"}` };
  if (r.status === 0 && out.user) return { user: out.user };
  return {};
}

const works = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: "ignore", shell: isWin, timeout: 60_000, env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" } });
  return !r.error && r.status === 0;
};

function installOneCli(root, pm) {
  const isPnpmWorkspace = pm.name === "pnpm" && existsSync(join(root, "pnpm-workspace.yaml"));
  // pnpm on PATH, else corepack's pnpm.
  const pnpm = works(isWin ? "pnpm.cmd" : "pnpm", ["--version"]) ? [isWin ? "pnpm.cmd" : "pnpm"] : [isWin ? "corepack.cmd" : "corepack", "pnpm"];
  const [cmd, args] =
    pm.name === "pnpm"
      ? [pnpm[0], [...pnpm.slice(1), "add", "--save-dev", ...(isPnpmWorkspace ? ["--workspace-root"] : []), `${CLI_PACKAGE}@latest`]]
      : // --include=dev: some machines set omit=dev globally, which would skip it.
        [isWin ? "npm.cmd" : "npm", ["install", "--save-dev", "--include=dev", "--no-audit", "--no-fund", `${CLI_PACKAGE}@latest`]];
  say(dim(`  $ ${cmd.replace(/\.cmd$/, "")} ${args.join(" ")}`));
  const r = spawnSync(cmd, args, { cwd: root, stdio: ["ignore", "inherit", "inherit"], shell: isWin, env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" } });
  return !r.error && r.status === 0;
}

// ---- the connect app --------------------------------------------------------

const TITLE = {
  gmail: "Gmail",
  "google-calendar": "Google Calendar",
  "outlook-mail": "Outlook Mail",
  "outlook-calendar": "Outlook Calendar",
  hubspot: "HubSpot",
  openai: "OpenAI",
  typesafe: "TypeSafe",
  "mistral-ai": "Mistral AI",
  teams: "Microsoft Teams",
  "people-data-labs": "People Data Labs",
};
const titleOf = (p) => TITLE[p] ?? p.split(/[-_]/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

/**
 * "Gmail (2 actions), Google Calendar (3 actions)" from connect.manifest.json.
 * `skip` leaves platforms out (ones one.connect.ts drops from the ask).
 */
export function describeAsk(root, { skip = [] } = {}) {
  try {
    const { actions = [] } = JSON.parse(readFileSync(join(root, "connect.manifest.json"), "utf8"));
    const counts = new Map();
    for (const a of actions) {
      if (!a?.platform || a.platform === "one" || a.grant === false || skip.includes(a.platform)) continue;
      counts.set(a.platform, (counts.get(a.platform) ?? 0) + 1);
    }
    return [...counts].map(([p, n]) => `${titleOf(p)} (${n} action${n === 1 ? "" : "s"})`).join(", ") || null;
  } catch {
    return null;
  }
}

/** Runs `one connect create`. The approval link prints on stderr as soon as it is ready. */
export function connectCreate(cli, root, args = []) {
  return new Promise((done) => {
    const child = spawn(cli.cmd, [...cli.pre, "--agent", "connect", "create", ...args], {
      cwd: root,
      stdio: ["inherit", "pipe", "inherit"],
      shell: cli.shell,
    });
    let stdout = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.on("error", (e) => done({ code: 1, out: { error: `could not start the One CLI (${e.message})` } }));
    child.on("close", (code) => done({ code, out: lastJson(stdout) ?? {} }));
  });
}

// ---- the guided flow ----------------------------------------------------------

/**
 * Prints who makes this and what is about to happen, asks before installing
 * anything, then gets the One CLI ready (installed, logged in). Returns the
 * CLI to use. Throws SetupStop with lines to print when it cannot go on, or
 * with EXIT_SKIPPED when the person says no.
 *
 *   appName     shown in the copy ("Remail")
 *   lastStep    the template's own last step, one short line
 *   onboarding  true when create-forkable runs it right after a fork
 *   yes         install without asking (an explicit --yes from the person)
 *   ask         what the app asks for, one line (default: from the manifest)
 *   askWho      who grants it (default "each user"; Lead: the operator)
 *   askNote     one more sentence after it, optional
 */
export async function prepareOne({ root, appName, lastStep, onboarding = false, yes = false, ask = describeAsk(root), askWho = "each user", askNote = "" }) {
  const pm = packageManager(root);
  const again = pm.run("connect");
  let cli = findOneCli(root);
  const usable = cli && cmp(cli.version, MIN_CLI) >= 0;
  const user = usable ? whoami(cli).user : null;

  // Already set up: say so in one line and go.
  if (usable && user && !onboarding) {
    say(`Using the One CLI ${cli.version} ${cli.where === "project" ? "in this project" : "on your PATH"}, logged in as ${user.email ?? user.name}.`);
    return { cli, pm, user };
  }

  say("");
  say(bold("Sign in with One"));
  say("");
  say(`Forkable is made by One (withone.ai). ${appName} signs people in with`);
  say("One Connect: each user connects their own accounts, sees what the app");
  say("may do, and can revoke it any time. Your app never holds their passwords.");
  say("");
  say(`To turn it on, you make a Connect app for ${appName}. Four steps:`);
  say("");
  const steps = [
    usable ? `The One CLI ${cli.version} is already ${cli.where === "project" ? "in this project" : "on your PATH"}` : "Install the One CLI into this project (node_modules, not global)",
    user ? `Logged in to One as ${user.email ?? user.name}` : "Log in to One in your browser",
    "Approve your Connect app in your browser",
    lastStep,
  ];
  steps.forEach((s, i) => say(`  ${i + 1}  ${s}`));
  if (ask) {
    say("");
    say(`${appName} will ask ${askWho} for: ${ask}.${askNote ? ` ${askNote}` : ""}`);
  }
  say("");

  if (!interactive() && !yes) {
    throw new SetupStop([
      "This needs a person at the keyboard: it opens a browser to log in and approve.",
      `Run ${bold(again)} in your own terminal.`,
    ]);
  }
  if (!yes && !(await confirm(`Set it up now? It takes a few minutes${usable ? "" : " (the One CLI installs in about 30 seconds)"}.`))) {
    throw new SetupStop([`Skipped. Run ${bold(again)} whenever you are ready. The sample keeps working without it.`], EXIT_SKIPPED);
  }

  // 1. The One CLI, in this project.
  if (!usable) {
    const range = cli?.node ?? CLI_NODE_FALLBACK;
    if (!nodeSatisfies(range)) {
      throw new SetupStop([
        `The One CLI needs Node.js ${range}. This is Node.js ${process.version}.`,
        `Update Node.js (https://nodejs.org), then run ${bold(again)}.`,
      ]);
    }
    say("");
    say(bold("1  Installing the One CLI into this project"));
    say(dim(cli ? `   The one on your PATH is ${cli.version}; connect apps need ${MIN_CLI} or later.` : "   About 30 seconds. It goes into node_modules and devDependencies, nothing global."));
    if (!installOneCli(root, pm)) {
      throw new SetupStop([`The install did not finish. Fix the error above, then run ${bold(again)}.`]);
    }
    cli = findOneCli(root);
    if (!cli || cli.where !== "project") throw new SetupStop([`The One CLI installed but could not be found in node_modules. Run ${bold(again)}.`]);
    say(`   Installed the One CLI ${cli.version}. Remove it any time with ${dim(`${pm.name} remove ${CLI_PACKAGE}`)}.`);
    if (!nodeSatisfies(cli.node)) {
      throw new SetupStop([`The One CLI ${cli.version} needs Node.js ${cli.node}. This is Node.js ${process.version}.`, `Update Node.js, then run ${bold(again)}.`]);
    }
  }

  // 2. Logged in.
  let who = whoami(cli);
  if (who.upgrade) throw new SetupStop([`The One CLI needs a newer Node.js: ${who.upgrade}`, `Then run ${bold(again)}.`]);
  if (!who.user) {
    say("");
    say(bold("2  Log in to One"));
    say("   Your browser opens a One page. Log in or make an account there,");
    say("   then come back to this window. It moves on by itself.");
    await pressEnter("   Open it?");
    runOne(cli, ["login"], { stdio: "inherit", encoding: undefined });
    who = whoami(cli);
    if (!who.user) throw new SetupStop(["Not logged in yet.", `Run ${bold(again)} to try again.`]);
  }
  say("");
  say(`${bold("2")}  Logged in to One as ${who.user.email ?? who.user.name}.`);
  return { cli, pm, user: who.user };
}

/**
 * Step 3: makes or updates the Connect app from one.connect.ts. Returns the
 * CLI's answer ({ outcome, envFile, ... }) or throws SetupStop.
 */
export async function approveApp({ cli, pm, root, appName, createArgs = [], ask = describeAsk(root) }) {
  const again = pm.run("connect");
  say("");
  say(bold("3  Approve your Connect app"));
  say(`   one.connect.ts describes it${ask ? `: it asks for ${ask}` : ""}.`);
  const noOpen = createArgs.includes("--no-open");
  say(`   ${noOpen ? "Open the link below in your browser." : "Your browser opens the approval page."} Check the name, the logo and`);
  say("   what it asks for, then press Approve. Nothing is made until you do.");
  if (interactive() && !noOpen) await pressEnter("   Open it?");
  say("");
  const { code, out } = await connectCreate(cli, root, createArgs);
  if (out.code === "NODE_UPGRADE_REQUIRED") throw new SetupStop([`The One CLI needs a newer Node.js: ${out.upgrade ?? ""}`, `Then run ${bold(again)}.`]);
  if (code !== 0 || out.error || !out.outcome) {
    throw new SetupStop([`${appName}'s Connect app was not made: ${out.error ?? `the One CLI exited ${code}`}.`, `Run ${bold(again)} to try again.`]);
  }
  say("");
  if (out.outcome === "created") say(`   ${appName}'s Connect app is made. Its ids are in ${out.envFile ?? ".env"}.`);
  else if (out.outcome === "updated") say(`   ${appName}'s Connect app is updated to match one.connect.ts.`);
  else say(`   ${appName}'s Connect app already matches one.connect.ts.`);
  return out;
}

/** Run main(); turn SetupStop into its lines and exit code. */
export function runMain(main) {
  main().catch((e) => {
    if (e instanceof SetupStop) {
      say("");
      for (const l of e.lines) say(l);
      process.exit(e.exitCode);
    }
    say(`\nconnect: ${e?.message ?? e}`);
    process.exit(1);
  });
}

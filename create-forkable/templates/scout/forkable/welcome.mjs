#!/usr/bin/env node
// Scout's welcome: the S mark and the next steps for a fresh fork.
//
// `npm create forkable` runs this after the sample (forkable.json names it as
// "welcome") and passes --dir <the new folder> and --pm <the package manager>.
// Inside a fork, `pnpm welcome` prints it again.
// No dependencies; plain Node. Fits 80 columns, honours NO_COLOR and CI.
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] ?? null : null;
};
const readJson = (file) => {
  try { return JSON.parse(readFileSync(join(root, file), "utf8")); } catch { return {}; }
};
function profile() {
  const file = join(root, "local", "profile.md");
  if (!existsSync(file)) return {};
  const text = readFileSync(file, "utf8");
  const field = (key) => {
    const v = text.match(new RegExp(`^${key}:\\s*"?(.*?)"?\\s*$`, "m"))?.[1] ?? "";
    return v && !v.includes("{{") ? v : null;
  };
  return { for: field("for"), in: field("in") };
}

const out = process.stdout;
out.on("error", () => process.exit(0));
const color = !process.env.NO_COLOR && (Boolean(process.env.FORCE_COLOR) || (out.isTTY && process.env.TERM !== "dumb"));
const truecolor = /truecolor|24bit/i.test(process.env.COLORTERM ?? "") || ["iTerm.app", "vscode", "WezTerm", "ghostty"].includes(process.env.TERM_PROGRAM ?? "");
const paint = (rgb, c256) => (s) => (!color ? s : truecolor ? `\x1b[38;2;${rgb}m${s}\x1b[39m` : `\x1b[38;5;${c256}m${s}\x1b[39m`);
const lime = paint("204;237;115", 191);
const moss = paint("98;123;111", 66);
const bold = (s) => (color ? `\x1b[1m${s}\x1b[22m` : s);
const dim = (s) => (color ? `\x1b[2m${s}\x1b[22m` : s);
const chip = (s) => (color ? (truecolor ? `\x1b[48;2;30;34;31m\x1b[38;2;226;250;238m ${s} \x1b[0m` : `\x1b[48;5;236m\x1b[38;5;255m ${s} \x1b[0m`) : `[${s}]`);
const visible = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

// Scout's S with its three signal arcs, in the one accent like the real mark.
const MARK = [
  "        ⢀⣀⣀⡀  ⠈⠑⠢⡀",
  "     ⢀⣴⣿⣿⣿⣿⣷⣦ ⠑⢄⠈⢢",
  "    ⢠⣿⣿⡿⠛⠻⣿⣿⡆ ⠣ ⢣",
  "    ⢸⣿⣿⣧⣀ ⠈⠉⠁",
  "     ⠻⣿⣿⣿⣿⣶⣤⣀",
  "       ⠉⠛⠿⣿⣿⣿⣷⡄",
  "    ⣀⣀   ⠈⢻⣿⣿⡇",
  "   ⠸⣿⣿⣦⣤⣴⣿⣿⡿⠁",
  "     ⠙⠻⠿⠿⠿⠛⠁",
];
const MARK_WIDTH = 22;

const pkg = readJson("package.json");
const forkable = readJson("forkable.json");
const who = profile();
const dir = arg("dir");
const pm = arg("pm") ?? "pnpm";
const name = forkable.name ?? pkg.name ?? "scout";
const upstream = name === "scout";
const title = upstream ? "Scout" : name;
const ui = "http://localhost:5690";

const beside = [
  `${bold(lime(title))}${upstream ? "" : dim("  forked from Scout")}`,
  "Every company that fits,",
  "and who to email at each.",
  "",
  dir ? `${moss("Forked into")} ./${dir}` : `${moss("Your fork is in")} ./${basename(root)}`,
  who.for || who.in ? `${moss("For")} ${[who.for, who.in && `in ${who.in}`].filter(Boolean).join(" ")}` : "",
  [chip("Exa"), chip("Firecrawl"), chip("Apollo"), chip("Hunter")].join(" "),
  [chip("ZeroBounce"), chip("Gmail"), chip("HubSpot"), chip("Attio")].join(" "),
  dim("Every call runs on your own accounts, through One."),
];

const cd = dir ? `cd ${dir} && ` : "";
const steps = [
  ["See the sample hunt", [lime(`${cd}${pm} start`), dim("25 real AI assistant companies, each rule with its quote. Nothing is sent.")]],
  ["Continue with One", [
    lime(`${cd}${pm} dev`),
    `Open ${bold(ui)}, press ${bold("Continue with One")}, connect your apps.`,
    dim("Works right away on the Scout app run by the One team."),
  ]],
  ["Your own Connect app (optional)", [
    `${lime(`${pm} connect`)}, then paste its two secrets at ${bold(`${ui}/setup/connect`)}.`,
    dim("Kept in your Keychain or ~/.scout, never in .env."),
  ]],
  ["Files to edit", [
    `${lime("one.connect.ts")}              the apps Scout asks for`,
    `${lime("server/src/engine/")}          how a hunt finds, reads and judges`,
    `${lime("local/profile.md")}            who this fork is for, and where`,
    `${lime("AGENTS.md")}                   point Claude Code or Codex here first`,
  ]],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const animate = color && !process.env.CI && !process.env.FORKABLE_NO_ANIMATION;
const wide = (out.columns || 100) >= 80;

async function main() {
  const lines = [""];
  if (wide) {
    for (let i = 0; i < Math.max(MARK.length, beside.length); i++) {
      const m = MARK[i] ?? "";
      lines.push(`  ${color ? m.replace(/\S+/g, (x) => lime(x)) : m}${" ".repeat(MARK_WIDTH - visible(m).length)}   ${beside[i] ?? ""}`.trimEnd());
    }
  } else {
    for (const l of MARK) lines.push(`  ${color ? lime(l) : l}`);
    lines.push("");
    for (const l of beside) if (l) lines.push(`  ${l}`);
  }
  lines.push("");
  for (const l of lines) {
    out.write(`${l}\n`);
    if (animate) await sleep(22);
  }
  out.write(`  ${bold("Next")}\n\n`);
  steps.forEach(([head, body], i) => {
    out.write(`  ${lime(String(i + 1))}  ${bold(head)}\n`);
    for (const b of body) out.write(`     ${b}\n`);
    out.write("\n");
  });
  out.write(`  ${dim(`Print this again with ${pm} welcome. More in README.md`)}\n\n`);
}

main();

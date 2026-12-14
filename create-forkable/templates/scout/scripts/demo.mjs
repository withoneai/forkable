// pnpm start: Scout with the sample hunt, keyless. No sign-in, no One calls, read only.
// It runs on its own throwaway folder and Postgres (never ~/.scout) and its own ports, so it can run
// next to your real Scout. SCOUT_DEMO_HOME keeps one folder to reuse; SCOUT_NO_OPEN skips the browser.
import { execSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const port = Number(process.env.SCOUT_DEMO_PORT ?? 52399);
const pgPort = Number(process.env.SCOUT_DEMO_PG_PORT ?? 55499);
const keep = process.env.SCOUT_DEMO_HOME;
const home = keep ? resolve(keep) : mkdtempSync(join(os.tmpdir(), "scout-demo-"));
if (home === resolve(os.homedir(), ".scout")) { console.error("The demo never uses ~/.scout. Pick another SCOUT_DEMO_HOME."); process.exit(2); }

// The UI, built when it is missing or older than its source.
const newest = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((m, d) => Math.max(m, d.isDirectory() ? newest(join(dir, d.name)) : statSync(join(dir, d.name)).mtimeMs), 0);
const dist = resolve(root, "ui/dist/index.html");
if (!existsSync(dist) || statSync(dist).mtimeMs < newest(resolve(root, "ui/src"))) {
  console.log("Building the app once…");
  execSync("pnpm --filter @scout/ui build", { cwd: root, stdio: "inherit" });
}

const base = `http://localhost:${port}`;
const server = spawn(process.execPath, [resolve(root, "server/node_modules/tsx/dist/cli.mjs"), "src/index.ts"], {
  cwd: resolve(root, "server"), stdio: ["ignore", "pipe", "inherit"],
  env: { ...process.env, SCOUT_DEMO: "1", SCOUT_HOME: home, SCOUT_PORT: String(port), SCOUT_PG_PORT: String(pgPort), SCOUT_UI_URL: base, SCOUT_CONNECT: "off" },
});
server.stdout.on("data", () => {}); // the server's own lines are about sign-in, which the demo has none of

const stop = () => { server.kill("SIGTERM"); };
let cleaned = false;
const clean = () => { if (cleaned) return; cleaned = true; if (!keep) rmSync(home, { recursive: true, force: true }); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
server.on("exit", (code) => { clean(); process.exit(code ?? 0); });

for (let i = 0; i < 120; i++) {
  try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* starting */ }
  await new Promise((r) => setTimeout(r, 500));
}
const url = `${base}/api/sample/open`;
console.log(`\nScout sample hunt: ${base}\nMade-up companies, read only, no keys. Ctrl+C to stop (the sample's folder is removed).\n`);
if (!process.env.SCOUT_NO_OPEN) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  spawn(cmd, process.platform === "win32" ? ["/c", "start", "", url] : [url], { stdio: "ignore", detached: true }).unref();
}

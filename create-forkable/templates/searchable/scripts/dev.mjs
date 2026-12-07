#!/usr/bin/env node
// pnpm dev: the server (tsx watch) and, once it answers, the Vite UI, with no shell syntax,
// so it runs the same in bash, zsh, cmd.exe and PowerShell.
//   node scripts/dev.mjs          server and UI
//   node scripts/dev.mjs server   the server only (pnpm dev:server)
// SEARCHABLE_PORT moves a second copy off 52289, and its UI by the same step off 5680 (scripts/ports.mjs);
// SEARCHABLE_UI_PORT sets the UI port itself. SEARCHABLE_UI_URL tells the server where the dev UI is, so
// sign-in comes back to Vite; it defaults to the UI port.
import concurrently from "concurrently";
import { serverPort, uiPort as uiPortOf } from "./ports.mjs";

const port = String(serverPort());
const uiPort = String(uiPortOf());
const env = { SEARCHABLE_UI_URL: process.env.SEARCHABLE_UI_URL || `http://localhost:${uiPort}` };
const serverOnly = process.argv[2] === "server";

const commands = [{ command: "pnpm --filter @searchable/server dev", name: "server", prefixColor: "yellow", env }];
if (!serverOnly) {
  commands.push({ command: `wait-on -t 60000 http-get://127.0.0.1:${port}/api/health && pnpm --filter @searchable/ui dev`, name: "ui", prefixColor: "magenta" });
}

const { result } = concurrently(commands, { killOthersOn: ["failure"], raw: serverOnly });
result.then(() => process.exit(0), () => process.exit(1));

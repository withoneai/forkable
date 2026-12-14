// Builds the npm package in pkg/: the UI, the server as one file, and the launcher.
// Usage: node scripts/pack.mjs   (builds only; publishing is a separate, human step)
//
// The package signs people in on Scout's own Connect app (token mode): it carries the app's
// public ids in connect-broker/public.json, never a secret. Every call goes from the person's
// computer straight to One on their own token; only the code exchange and the refresh go
// through Scout's broker (https://scout.one.new).
import { execSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const pkg = resolve(root, "pkg");

rmSync(resolve(pkg, "dist"), { recursive: true, force: true });
execSync("pnpm --filter ./ui build", { cwd: root, stdio: "inherit" });
cpSync(resolve(root, "ui/dist"), resolve(pkg, "dist/ui"), { recursive: true });
execSync(
  "pnpm exec esbuild server/src/index.ts --bundle --platform=node --format=esm --target=node20 " +
    "--outfile=pkg/dist/server.js --external:embedded-postgres --external:pg --external:pg-native --log-level=warning " +
    `--banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"`,
  { cwd: root, stdio: "inherit" },
);
cpSync(resolve(root, "one.connect.ts"), resolve(pkg, "one.connect.ts"));
mkdirSync(resolve(pkg, "connect-broker"), { recursive: true });
cpSync(resolve(root, "connect-broker/public.json"), resolve(pkg, "connect-broker/public.json"));
cpSync(resolve(root, "LICENSE"), resolve(pkg, "LICENSE"));
console.log("packed pkg/ (Sign in with One on Scout's own Connect app)");

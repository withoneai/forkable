// npm leaves every `.gitignore` out of a published package, so a fork made from the
// tarball had none and `git add .` staged node_modules and .env. Templates therefore ship
// each `.gitignore` as `gitignore` (sync-template renames them), and create-forkable,
// update and the mirror script rename them back. Zero dependencies.
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git"]);

function walk(dir, from, to) {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) n += walk(p, from, to);
    } else if (e.name === from && !existsSync(join(dir, to))) {
      renameSync(p, join(dir, to));
      n++;
    }
  }
  return n;
}

/** In a template on its way into the package: every `.gitignore` becomes `gitignore`. */
export const packGitignores = (dir) => walk(dir, ".gitignore", "gitignore");

/** In a fork (or a mirror, or an update's scratch copy): every `gitignore` becomes `.gitignore`. */
export const restoreGitignores = (dir) => walk(dir, "gitignore", ".gitignore");

/** The lines every fork's root `.gitignore` must have. */
export const DEFAULT_GITIGNORE = ["node_modules", "dist", ".env", ".env.*", "!.env.example", "*.log", ".DS_Store", "tsconfig.tsbuildinfo"];

/** Adds the default lines a fork's root `.gitignore` lacks (makes one when the template has none). */
export function ensureGitignore(dir) {
  const path = join(dir, ".gitignore");
  const existing = existsSync(path) ? readFileSync(path, "utf8").split("\n").map((l) => l.trimEnd()) : [];
  const lines = existing.filter((l, i) => l || i < existing.length - 1);
  for (const l of DEFAULT_GITIGNORE) if (!lines.includes(l)) lines.push(l);
  writeFileSync(path, `${lines.join("\n")}\n`);
}

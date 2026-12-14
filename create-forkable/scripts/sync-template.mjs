#!/usr/bin/env node
// Copies each template's source repo into templates/<id> so it ships
// inside this package's npm tarball. Run before `npm pack`/`npm publish`
// (wired as "prepack") and by hand after editing a source repo.
//
//   node scripts/sync-template.mjs              every template
//   node scripts/sync-template.mjs --only <id>  one template (repeatable); the
//                                               rest are left alone
//   node scripts/sync-template.mjs --only searchable --ref <ref>
//                                               export another git ref of the
//                                               git-sourced templates
//   node scripts/sync-template.mjs --only scout --src <repo>
//                                               read one template's source repo
//                                               from another folder than the
//                                               default below
//
// A template with a `ref` is exported from git (`git archive <ref>`), not
// copied from its working tree, so private untracked or uncommitted files
// in that repo never reach the package. Searchable defaults to its
// `searchable-public` branch, Builder to `public-ready`, Remail to `remail-public`,
// Scout to `dev` (github.com/withoneai/forkable-scout: `dev` is the source,
// `main` is the mirror the template-mirrors workflow rewrites).
//
// Each source repo is read from the path in TEMPLATES below. --src <path>, with
// exactly one --only <id>, reads that template's repo from another folder, e.g.
//   node scripts/sync-template.mjs --only scout --src ~/code/forkable-scout --ref origin/dev
//
// Pull requests to withoneai/forkable edit templates/<id> too. So a git-sourced
// template is only overwritten when its source ref already has every change
// merged here since the last sync; otherwise it stops and names the files.
// scripts/sync-state.json records which source commit each sync copied (commit
// it with the template). --allow-revert overwrites anyway.
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import { packGitignores } from "../bin/gitignore.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, "..");

const SKIP = new Set(["node_modules", "package-lock.json", ".git", "dist", "tsconfig.tsbuildinfo", ".env", ".DS_Store"]);
// Relative-path prefixes to drop even though their basename isn't generic:
// developer-only evidence (QA screenshots), not part of what a fork needs.
const SKIP_PATHS = ["docs/qa", "site/docs/qa", "scripts/release", "packages/core/scripts/audit", "packages/core/scripts/rehearse-merge"];

const TEMPLATES = [
  { id: "forkable-starter", src: join(here, "..", "..", "starter") },
  { id: "remail", src: join(homedir(), "projects", "connect-usecases", "rill"), ref: "remail-public" },
  { id: "searchable", src: join(homedir(), "projects", "connect-usecases", "search"), ref: "searchable-public" },
  { id: "builder", src: join(homedir(), "projects", "connect-usecases", "builder"), ref: "public-ready" },
  { id: "scout", src: join(homedir(), "projects", "connect-usecases", "scout"), ref: "dev" },
];

const only = [];
let refOverride = null;
let srcOverride = null;
let allowRevert = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--only") {
    const id = argv[++i];
    if (!id) {
      console.error("sync-template: --only needs a template id");
      process.exit(2);
    }
    only.push(id);
  } else if (a.startsWith("--only=")) only.push(a.slice("--only=".length));
  else if (a === "--ref") {
    refOverride = argv[++i];
    if (!refOverride) {
      console.error("sync-template: --ref needs a git ref");
      process.exit(2);
    }
  } else if (a.startsWith("--ref=")) refOverride = a.slice("--ref=".length);
  else if (a === "--src") {
    srcOverride = argv[++i];
    if (!srcOverride) {
      console.error("sync-template: --src needs a path");
      process.exit(2);
    }
  } else if (a.startsWith("--src=")) srcOverride = a.slice("--src=".length);
  else if (a === "--allow-revert") allowRevert = true;
  else if (a === "-h" || a === "--help") {
    console.log(`Usage: node scripts/sync-template.mjs [--only <id>]... [--ref <git ref>] [--src <repo>] [--allow-revert]\nTemplates: ${TEMPLATES.map((t) => t.id).join(", ")}`);
    process.exit(0);
  } else {
    console.error(`sync-template: unknown argument "${a}"`);
    process.exit(2);
  }
}
const unknown = only.filter((id) => !TEMPLATES.some((t) => t.id === id));
if (unknown.length) {
  console.error(`sync-template: no template "${unknown.join('", "')}". Available: ${TEMPLATES.map((t) => t.id).join(", ")}`);
  process.exit(2);
}

if (srcOverride && only.length !== 1) {
  console.error("sync-template: --src needs exactly one --only <id>, the template whose source repo it names");
  process.exit(2);
}

const selected = (only.length ? TEMPLATES.filter((t) => only.includes(t.id)) : TEMPLATES).map((t) =>
  srcOverride ? { ...t, src: resolve(srcOverride) } : t,
);
if (refOverride && !selected.some((t) => t.ref)) {
  console.error(`sync-template: --ref only applies to git-sourced templates (${TEMPLATES.filter((t) => t.ref).map((t) => t.id).join(", ")})`);
  process.exit(2);
}

// `git archive <ref>` of src into a fresh temp dir. Returns its path.
function exportRef(id, src, ref) {
  const verify = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: src, encoding: "utf8" });
  if (verify.status !== 0) throw new Error(`no git ref "${ref}" in ${src}`);
  const full = verify.stdout.trim();
  const sha = full.slice(0, 7);
  const dir = mkdtempSync(join(tmpdir(), `forkable-sync-${id}-`));
  const archive = spawnSync("git", ["archive", "--format=tar", ref], { cwd: src, maxBuffer: 1024 * 1024 * 1024 });
  if (archive.status !== 0) throw new Error(`git archive ${ref} failed in ${src}: ${archive.stderr}`);
  const untar = spawnSync("tar", ["-x", "-C", dir], { input: archive.stdout });
  if (untar.status !== 0) throw new Error(`tar failed for ${id}: ${untar.stderr}`);
  return { dir, label: `${src}@${ref} (${sha})`, sha: full };
}

// ---- the revert check ------------------------------------------------------
const STATE = join(here, "sync-state.json");
const readState = () => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {});
const git = (args, o = {}) => spawnSync("git", args, { cwd: packageRoot, maxBuffer: 1024 * 1024 * 1024, ...o });
const gitOut = (args) => { const r = git(args, { encoding: "utf8" }); return r.status === 0 ? r.stdout.trimEnd() : null; };
// this package's path inside its git repo ("create-forkable/"), or null outside git
const repoPrefix = gitOut(["rev-parse", "--show-prefix"]);

// The commit of this repo whose templates/<id> matched the source at the last sync.
function baselineFor(id) {
  const e = readState()[id];
  if (!e || !(e.baseline || e.source)) return null;
  if (e.baseline) return gitOut(["rev-parse", "--verify", "--quiet", `${e.baseline}^{commit}`]);
  // the commit that recorded this source sha; none yet means the sync is not committed, so nothing merged after it
  return gitOut(["log", "-1", "--format=%H", "-S", e.source, "--", "scripts/sync-state.json"]) || "HEAD";
}

// Files merged here since the baseline whose change the staged copy does not have.
function revertedBy(id, staged, base) {
  const dir = `${repoPrefix}templates/${id}/`;
  const changed = gitOut(["diff", "--name-status", "--no-renames", base, "HEAD", "--", `templates/${id}`]);
  if (!changed) return [];
  const strip = dir.split("/").filter(Boolean).length + 1; // a/<dir>
  const out = [];
  for (const line of changed.split("\n")) {
    const [status, path] = line.split("\t");
    const rel = path.slice(dir.length);
    const at = join(staged, rel);
    if (status === "D") { if (existsSync(at)) out.push(rel); continue; }
    const head = git(["show", `HEAD:${path}`]).stdout;
    if (existsSync(at) && Buffer.compare(readFileSync(at), head) === 0) continue;
    if (status === "A") { out.push(rel); continue; }
    // the source may have the change plus more of its own: it counts if the change undoes cleanly from it
    const patch = git(["diff", "--binary", "--unified=1", base, "HEAD", "--", `:(top)${path}`]).stdout;
    const undo = spawnSync("git", ["apply", "--check", "--reverse", `-p${strip}`], { cwd: staged, input: patch });
    if (!existsSync(at) || undo.status !== 0) out.push(rel);
  }
  return out;
}

for (const { id, src: repo, ref: defaultRef } of selected) {
  const dest = join(packageRoot, "templates", id);
  if (!existsSync(repo)) {
    console.error(`sync-template: no source for "${id}" at ${repo}`);
    process.exitCode = 1;
    continue;
  }
  const ref = defaultRef ? refOverride ?? defaultRef : null;
  let src = repo;
  let label = repo;
  let scratch = null;
  let sourceSha = null;
  if (ref) {
    try {
      ({ dir: scratch, label, sha: sourceSha } = exportRef(id, repo, ref));
      src = scratch;
    } catch (e) {
      console.error(`sync-template: ${e.message}`);
      process.exitCode = 1;
      continue;
    }
  }
  // stage the copy first, so the check sees exactly what would land in templates/<id>
  const staged = mkdtempSync(join(tmpdir(), `forkable-staged-${id}-`));
  cpSync(src, staged, {
    recursive: true,
    filter: (path) => {
      if (SKIP.has(path.split("/").pop() ?? "")) return false;
      const rel = relative(src, path).split(sep).join("/");
      return !SKIP_PATHS.some((p) => rel === p || rel.startsWith(`${p}/`));
    },
  });
  // npm drops `.gitignore` from the tarball, so it ships as `gitignore` (bin/gitignore.mjs).
  packGitignores(staged);
  if (scratch) rmSync(scratch, { recursive: true, force: true });

  if (ref && repoPrefix !== null && !allowRevert) {
    const base = baselineFor(id);
    if (!base) console.warn(`sync-template: no record of the last ${id} sync in scripts/sync-state.json, so merged changes were not checked`);
    const lost = base ? revertedBy(id, staged, base) : [];
    if (lost.length) {
      const commits = gitOut(["log", "--format=  %h %an: %s", `${base}..HEAD`, "--", `templates/${id}`]);
      const strip = `${repoPrefix}templates/${id}/`.split("/").filter(Boolean).length + 1;
      console.error(`sync-template: stopped. ${ref} does not have changes merged into templates/${id} since ${base.slice(0, 7)}, so syncing would undo them:\n${lost.map((f) => `  ${f}`).join("\n")}\n\nFrom:\n${commits}\n\nBring them into ${ref} first, for example:\n  git -C ${packageRoot} diff ${base.slice(0, 7)} HEAD -- templates/${id} | git -C ${repo} apply -p${strip} --3way\nor run again with --allow-revert to drop them on purpose. templates/${id} was left as it is.`);
      rmSync(staged, { recursive: true, force: true });
      process.exitCode = 1;
      continue;
    }
  }

  rmSync(dest, { recursive: true, force: true });
  cpSync(staged, dest, { recursive: true });
  rmSync(staged, { recursive: true, force: true });
  if (sourceSha) {
    const state = readState();
    state[id] = { ref, source: sourceSha };
    writeFileSync(STATE, `${JSON.stringify(state, null, 2)}\n`);
  }
  console.log(`sync-template: copied ${label} -> ${dest}`);
}

// Copies the Searchable brand kit from the Forkable brand system into the app and
// the landing page. The kit is generated in the Forkable repo (design/system).
// Point SEARCHABLE_BRAND_KIT at its design/brand/searchable folder (default: the One
// palette checkout at ~/projects/forkable-one-palette). The app keeps the search-* file names. Never hand-edit the copies, re-run this instead:
// node scripts/sync-brand.mjs
import { cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const kit = process.env.SEARCHABLE_BRAND_KIT ?? join(homedir(), "projects/forkable-one-palette/design/brand/searchable");
if (!existsSync(kit)) throw new Error(`Brand kit not found at ${kit}`);
const root = new URL("..", import.meta.url).pathname;

for (const app of ["ui", "site"]) {
  const pub = join(root, app, "public");
  const assets = join(root, app, "src/assets/brand");
  mkdirSync(assets, { recursive: true });
  for (const f of ["mark-current.svg", "mark-on-dark.svg", "mark-on-light.svg"])
    copyFileSync(join(kit, "marks", `searchable-${f}`), join(assets, `search-${f}`));
  copyFileSync(join(kit, "lockups/searchable-lockup-horizontal-current.svg"), join(assets, "search-lockup-horizontal-current.svg"));
  copyFileSync(join(kit, "favicon.svg"), join(pub, "favicon.svg"));
  copyFileSync(join(kit, "favicon.ico"), join(pub, "favicon.ico"));
  copyFileSync(join(kit, "apple-touch-icon.png"), join(pub, "apple-touch-icon.png"));
  cpSync(join(kit, "icon"), join(pub, "brand/icon"), { recursive: true });
}
// The landing page links these sizes from index.html and its manifest.
const sitePub = join(root, "site/public");
for (const s of [16, 32, 512]) copyFileSync(join(kit, `icon/searchable-icon-on-dark-${s}.png`), join(sitePub, `icon-${s}.png`));
// The share card is the kit's og.svg as is (One palette: Ink ground).
const og = readFileSync(join(kit, "og.svg"), "utf8");
const ogSvg = join(tmpdir(), "search-og.svg");
writeFileSync(ogSvg, og);
execFileSync("rsvg-convert", ["-w", "1200", "-h", "630", ogSvg, "-o", join(sitePub, "og.png")]);
// 48 and 192 aren't in the kit; scale them from the 512 (sips ships with macOS).
for (const s of [48, 192])
  execFileSync("sips", ["-z", String(s), String(s), join(kit, "icon/searchable-icon-on-dark-512.png"), "--out", join(sitePub, `icon-${s}.png`)], { stdio: "ignore" });
console.log(`Synced the Searchable brand kit from ${kit}`);

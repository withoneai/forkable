// Copies the Searchable brand kit from the Forkable brand system into the app and
// the landing page. The kit is generated in the Forkable repo (design/system).
// Point SEARCHABLE_BRAND_KIT at its design/brand/searchable folder (default: the One
// palette checkout at ~/projects/forkable-one-palette). The app keeps the search-* file names. Never hand-edit the copies, re-run this instead:
// node scripts/sync-brand.mjs
import { cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const ICON_FILES = ["favicon.ico", "favicon.svg", "apple-touch-icon.png", "icon-16.png", "icon-32.png", "icon-48.png", "icon-192.png", "icon-512.png"];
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
  cpSync(join(kit, "icon"), join(pub, "brand/icon"), { recursive: true });
}
// The favicons and app icons are the glossy mark (cropped tight), not the letter kit: their source of truth
// is site/public. Copy them into the app so both serve the same icons; never from the kit (that brought back
// the old letter mark).
const sitePub = join(root, "site/public");
for (const f of ICON_FILES) copyFileSync(join(sitePub, f), join(root, "ui/public", f));
// The share card is the kit's og.svg as is (One palette: Ink ground).
const og = readFileSync(join(kit, "og.svg"), "utf8");
const ogSvg = join(tmpdir(), "search-og.svg");
writeFileSync(ogSvg, og);
execFileSync("rsvg-convert", ["-w", "1200", "-h", "630", ogSvg, "-o", join(sitePub, "og.png")]);
console.log(`Synced the Searchable brand kit from ${kit}`);

// Unit test for lib/keys.ts chord(): the binding name a key event resolves to.
// Run: node --experimental-strip-types scripts/test-keys.mjs   (or `pnpm test:keys`)
// The three that used to be dead (Shift+U, Cmd+Shift+A, Cmd+Shift+J) are first.
import assert from "node:assert/strict";
import { chord } from "../src/lib/keys.ts";

const ev = (key, mods = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
const cases = [
  ["shift+u", ev("U", { shiftKey: true })],
  ["mod+shift+a", ev("A", { metaKey: true, shiftKey: true })],
  ["mod+shift+j", ev("j", { ctrlKey: true, shiftKey: true })],
  ["j", ev("j")],
  ["mod+k", ev("k", { metaKey: true })],
  ["mod+enter", ev("Enter", { metaKey: true })],
  ["shift+enter", ev("Enter", { shiftKey: true })],
  ["?", ev("?", { shiftKey: true })],   // Shift+/ arrives as "?": the symbol already says shift
  ["\\", ev("\\")],
  ["[", ev("[")],
  ["escape", ev("Escape")],
  ["space", ev(" ")],
  ["arrowdown", ev("ArrowDown")],
  ["1", ev("1")],
];
let failed = 0;
for (const [want, e] of cases) {
  const got = chord(e);
  try { assert.equal(got, want); console.log(`ok    ${want}`); }
  catch { failed++; console.log(`FAIL  wanted ${want}, got ${got}`); }
}
console.log(`${cases.length - failed} of ${cases.length} passed`);
process.exit(failed ? 1 : 0);

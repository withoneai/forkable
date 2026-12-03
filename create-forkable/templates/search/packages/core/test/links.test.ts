// E-57: item links and meeting links are https, http or mailto, or nothing.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { safeFacets, safeLink } from "../src/links.js";

describe("safe links (E-57)", () => {
  it("keeps web and mail links", () => {
    for (const u of ["https://mail.google.com/mail/u/0/#inbox/abc", "http://localhost:3000/x", "mailto:priya@globex.example", "https://meet.google.com/abc-defg-hij"]) assert.equal(safeLink(u), u);
  });
  it("drops scripts, data, files and app schemes", () => {
    for (const u of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,<script>1</script>", "file:///etc/passwd", "vscode://evil/run", "ms-word:ofe|u|https://x", "zoommtg://zoom.us/join", "not a url", "", null, 42]) assert.equal(safeLink(u), null, String(u));
  });
  it("takes an unsafe joinUrl out of the facets", () => {
    assert.deepEqual(safeFacets({ kind: "event", joinUrl: "javascript:alert(1)", location: "Room 4" }), { kind: "event", location: "Room 4" });
    const ok = { kind: "event", joinUrl: "https://zoom.us/j/1" };
    assert.equal(safeFacets(ok), ok);
  });
});

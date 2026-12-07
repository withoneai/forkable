// Test-only clock seam: `node --import ./scripts/aged/fake-clock.mjs` shifts this process's clock
// (Date.now and new Date() with no argument) by the milliseconds written in SEARCHABLE_FAKE_CLOCK_FILE.
// The file is read again at most every 100 ms, so a running server can be moved forward without a restart.
// Never loaded by the app itself; scripts/aged/run.mjs uses it to age a running sample.
import { readFileSync } from "node:fs";
const file = process.env.SEARCHABLE_FAKE_CLOCK_FILE;
if (file) {
  const RealDate = Date;
  const realNow = RealDate.now.bind(RealDate);
  let offset = 0, readAt = 0;
  const shift = () => {
    const t = realNow();
    if (t - readAt > 100) { readAt = t; try { offset = Number(readFileSync(file, "utf8").trim()) || 0; } catch { offset = 0; } }
    return offset;
  };
  class FakeDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(realNow() + shift()); else super(...args); }
    static now() { return realNow() + shift(); }
  }
  globalThis.Date = FakeDate;
}

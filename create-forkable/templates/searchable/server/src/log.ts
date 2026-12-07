// Server log lines (E-41): a timestamp on each, nothing private in them, and an error that
// repeats (one per embedding batch, one per page) printed once a minute with a count.
//
// What never reaches a log: query parameters (a failed query's "params:" list held search
// words, addresses and item text; one line was 1.7 MB), bearer tokens, OAuth codes and
// secrets, Connect keys. Lines are capped. SEARCHABLE_DEBUG=1 keeps SQL parameters for a person
// debugging on their own computer.

import { closeSync, existsSync, fchmodSync, fstatSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

const MAX_LINE = 2000;
const WINDOW_MS = 60_000;

/** A log line with the private parts taken out. */
export function scrub(line: string): string {
  let s = line;
  if (process.env.SEARCHABLE_DEBUG !== "1") {
    // drizzle / pg: "Failed query: <sql>\nparams: a,b,c" keeps the statement's start only
    s = s.replace(/(Failed query: )([\s\S]*?)\nparams:[\s\S]*?(?=\n\s*at |\n\S|$)/g, (_m, p: string, q: string) => `${p}${q.replace(/\s+/g, " ").slice(0, 200)} [parameters not logged]`);
    s = s.replace(/\bparams: [^\n]*/g, "params: [not logged]");
  }
  s = s
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]")
    .replace(/\b(sat_|srt_|sac_|sk_live_|sk_test_|ck_|cu_)[A-Za-z0-9_-]{8,}/g, "$1[redacted]")
    .replace(/\b(client_secret|refresh_token|access_token|code_verifier|password|secret)(["']?\s*[:=]\s*["']?)[^\s"',&]+/gi, "$1$2[redacted]");
  return s.length > MAX_LINE ? `${s.slice(0, MAX_LINE)} ... (${s.length - MAX_LINE} more characters not logged)` : s;
}

export interface Logger { (line: string): void; flush(): void }

/** A logger that timestamps, scrubs and folds repeats into one line a minute per message. */
export function makeLogger(write: (line: string) => void = (l) => console.log(l), now: () => number = Date.now): Logger {
  const seen = new Map<string, { first: number; count: number; timer: ReturnType<typeof setTimeout> | null }>();
  const stamp = (t: number) => new Date(t).toISOString();
  const report = (key: string) => {
    const s = seen.get(key);
    if (!s) return;
    seen.delete(key);
    if (s.timer) clearTimeout(s.timer);
    if (s.count > 0) write(`${stamp(now())} ${key} (x${s.count} more in the last minute)`);
  };
  const log = ((line: string) => {
    const key = scrub(line);
    const t = now();
    const s = seen.get(key);
    if (s && t - s.first < WINDOW_MS) { s.count++; return; }
    if (s) report(key);
    write(`${stamp(t)} ${key}`);
    const timer = setTimeout(() => report(key), WINDOW_MS);
    timer.unref?.();
    seen.set(key, { first: t, count: 0, timer });
  }) as Logger;
  log.flush = () => { for (const k of [...seen.keys()]) report(k); };
  return log;
}

// ---------- a size-capped log file (E-41) ----------

export const LOG_FILE = { maxBytes: 5 * 1024 * 1024, keep: 3 } as const;

/**
 * Appends lines to `path` (0600, its folder 0700). When the next line would pass `maxBytes`, the file
 * moves to `.1` (`.1` to `.2`, and so on) and a new one starts, so at most `keep` files of about
 * `maxBytes` each are ever kept. A write that fails (disk full, the folder removed) is dropped:
 * stdout still has the line, and the log never stops Searchable.
 */
export function rotatingFile(path: string, o: { maxBytes?: number; keep?: number } = {}): ((line: string) => void) & { close(): void } {
  const maxBytes = o.maxBytes ?? LOG_FILE.maxBytes;
  const keep = Math.max(1, o.keep ?? LOG_FILE.keep);
  let fd: number | null = null;
  let size = 0;
  const open = () => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    fd = openSync(path, "a", 0o600);
    try { fchmodSync(fd, 0o600); } catch { /* not ours to change */ }
    size = fstatSync(fd).size;
  };
  const rotate = () => {
    if (fd !== null) { closeSync(fd); fd = null; }
    for (let i = keep - 1; i >= 1; i--) {
      const from = i === 1 ? path : `${path}.${i - 1}`;
      if (existsSync(from)) renameSync(from, `${path}.${i}`);
    }
    if (keep === 1 && existsSync(path)) rmSync(path);
    open();
  };
  const write = ((line: string) => {
    try {
      if (fd === null) open();
      const buf = Buffer.from(`${line}\n`, "utf8");
      if (size > 0 && size + buf.length > maxBytes) rotate();
      writeSync(fd!, buf);
      size += buf.length;
    } catch { /* the file is best effort */ }
  }) as ((line: string) => void) & { close(): void };
  write.close = () => { if (fd !== null) { try { closeSync(fd); } catch { /* closed */ } fd = null; } };
  return write;
}

const sinks: ((line: string) => void)[] = [];
/** Also write every server log line to `<home>/logs/server.log` (rotated). Once per process; returns the path. */
export function logToFile(home: string): string {
  const path = join(home, "logs", "server.log");
  if (!fileSinks.has(path)) { const f = rotatingFile(path); fileSinks.set(path, f); sinks.push(f); }
  return path;
}
const fileSinks = new Map<string, (line: string) => void>();

/** The process's logger (node.ts uses it unless a test passes its own): stdout, plus the log file once logToFile ran. */
export const serverLog = makeLogger((l) => { console.log(l); for (const s of sinks) s(l); });

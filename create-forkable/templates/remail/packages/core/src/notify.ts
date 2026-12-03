import { execFile } from "node:child_process";

// A desktop notification when Remail runs on the user's own Mac. No dependency:
// macOS ships `osascript`. Everywhere else, and whenever anything goes wrong,
// this does nothing. It never throws and never blocks the caller.

export type Notifier = (title: string, body: string) => void;

/** A string as an AppleScript literal: control characters out, backslashes and quotes escaped, clipped. */
export function appleScriptString(s: string, max = 180): string {
  const clean = s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Shows a macOS notification. A no-op on other platforms. The text is passed as one argument, never through a shell. */
export const desktopNotify: Notifier = (title, body) => {
  if (process.platform !== "darwin") return;
  try {
    const script = `display notification ${appleScriptString(body)} with title ${appleScriptString(title, 80)}`;
    const child = execFile("osascript", ["-e", script], { timeout: 5000 }, () => {});
    child.on("error", () => {});
    child.unref?.();
  } catch {
    // a notification is a nicety
  }
};

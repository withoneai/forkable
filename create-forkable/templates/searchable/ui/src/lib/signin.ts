// What came back from One's consent (B-01). @withone/connect puts ?one_connect=error&
// one_connect_error=<declined|expired|failed> on the return URL and strips it soon after;
// the shell's redirect to /start used to drop it first, so a cancelled or failed sign-in
// came back to the start screen with no word. main.tsx calls `captureSignInReturn` before
// anything renders; the start screen reads it once.
const KEY = "search.signin.return";

export type SignInReturn = { status: "success" | "error"; code: "declined" | "expired" | "failed" | null; at: number };

export function captureSignInReturn(search: string = window.location.search): void {
  const p = new URLSearchParams(search);
  const status = p.get("one_connect");
  if (status !== "success" && status !== "error") return;
  const raw = p.get("one_connect_error");
  const code = raw === "declined" || raw === "expired" ? raw : status === "error" ? "failed" : null;
  try { sessionStorage.setItem(KEY, JSON.stringify({ status, code, at: Date.now() } satisfies SignInReturn)); } catch { /* private mode */ }
}

/** The last sign-in result, once (cleared on read), if it came back in the last 10 minutes. */
export function takeSignInReturn(): SignInReturn | null {
  try {
    const v = sessionStorage.getItem(KEY);
    if (!v) return null;
    sessionStorage.removeItem(KEY);
    const r = JSON.parse(v) as SignInReturn;
    return Date.now() - r.at < 10 * 60_000 ? r : null;
  } catch { return null; }
}

/** What the start screen says about it. */
export function signInMessage(r: SignInReturn, signedIn: boolean): { title: string; detail: string } | null {
  if (r.status === "success") return signedIn ? null : { title: "One said yes, but Searchable could not finish signing you in.", detail: "Try again. If it happens twice, restart Searchable with pnpm dev." };
  if (r.code === "declined") return { title: "Sign in did not finish.", detail: "You closed One before allowing access, so nothing was shared. Try again when you're ready." };
  if (r.code === "expired") return { title: "The sign-in took too long and expired.", detail: "Nothing was shared. Start again, it takes about a minute." };
  return { title: "One could not finish the sign-in.", detail: "Nothing was shared. Try again. If it keeps happening, restart Searchable with pnpm dev." };
}

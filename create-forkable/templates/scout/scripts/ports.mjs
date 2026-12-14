// The ports a copy of Scout uses. The server on SCOUT_PORT (52390, the port Scout's own Connect
// app returns sign-ins to); the dev UI (Vite) on 5690, or SCOUT_UI_URL when set.
export const DEFAULT_PORT = 52390;
export const DEFAULT_UI_URL = "http://localhost:5690";

/** @param {Record<string, string | undefined>} env */
export function serverPort(env = process.env) {
  const p = Number(env.SCOUT_PORT);
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : DEFAULT_PORT;
}

/** @param {Record<string, string | undefined>} env */
export function uiUrl(env = process.env) {
  return (env.SCOUT_UI_URL ?? DEFAULT_UI_URL).replace(/\/+$/, "");
}

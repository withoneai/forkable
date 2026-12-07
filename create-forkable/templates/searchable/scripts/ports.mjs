// The ports a copy of Searchable uses, from SEARCHABLE_PORT (E-48). One rule for pnpm dev, the Vite UI
// and pnpm connect: the server on SEARCHABLE_PORT (52289), the dev UI on SEARCHABLE_UI_PORT, which by
// default moves by the same step as the server (SEARCHABLE_PORT=52290 puts the UI on 5681), so a
// second copy never lands on the first one's UI. Vite refuses a taken UI port instead of moving.
export const DEFAULT_PORT = 52289;
export const DEFAULT_UI_PORT = 5680;

/** @param {Record<string, string | undefined>} env */
export function serverPort(env = process.env) {
  const p = Number(env.SEARCHABLE_PORT);
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : DEFAULT_PORT;
}

/** @param {Record<string, string | undefined>} env */
export function uiPort(env = process.env) {
  const set = Number(env.SEARCHABLE_UI_PORT);
  if (Number.isInteger(set) && set > 0 && set < 65536) return set;
  const moved = DEFAULT_UI_PORT + (serverPort(env) - DEFAULT_PORT);
  return moved > 1024 && moved < 65536 ? moved : DEFAULT_UI_PORT;
}

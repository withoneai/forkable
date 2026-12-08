/** A value for `like`: its own % and _ (and the escape itself) match only themselves (Postgres escapes with \ by default). B15. */
export function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

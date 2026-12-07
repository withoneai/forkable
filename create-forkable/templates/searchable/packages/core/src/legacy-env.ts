// Search was renamed Searchable on 2026-12-07, and its settings moved from SEARCH_* to SEARCHABLE_*.
// A fork's .env or a shell can still carry the old names, so each SEARCH_X with no SEARCHABLE_X
// is copied across once. A new name that is set always wins.

export function adoptLegacyEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const k of Object.keys(env)) {
    if (!k.startsWith("SEARCH_") || k.startsWith("SEARCHABLE_")) continue;
    const next = `SEARCHABLE_${k.slice("SEARCH_".length)}`;
    if (env[next] === undefined) env[next] = env[k];
  }
}

adoptLegacyEnv();

// The core tests pick their engine from SEARCHABLE_TEST_DB only (helpers.ts). A database setting left in
// the shell (SEARCHABLE_DB=pglite, a PGlite folder, an external URL) must not move them: boot() reads those
// when a test gives no engine, and the embedded Postgres boot test then started PGlite and the run hung.
for (const k of ["SEARCHABLE_DB", "SEARCHABLE_PGLITE_DIR", "SEARCHABLE_DATABASE_URL", "DATABASE_URL"]) delete process.env[k];

import { defineConfig } from "drizzle-kit";
// A fork's own migrations (E-15): its tables live in schema-local.ts, its migrations in migrations-local.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema-local.ts",
  out: "./src/db/migrations-local",
  migrations: { table: "__search_local_migrations" },
});

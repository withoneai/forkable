// A fork's own tables (E-15). Put tables your fork adds here, never in schema.ts, then run
// `pnpm db:generate:local`: drizzle-kit writes the migration into src/db/migrations-local, which
// Searchable applies after its own migrations and records in its own table. Upstream updates never
// touch this file or that folder, so `npm create forkable@latest update` merges cleanly.
//
// import { pgTable, text } from "drizzle-orm/pg-core";
// export const myNotes = pgTable("my_notes", { id: text("id").primaryKey(), body: text("body").notNull() });

export {};

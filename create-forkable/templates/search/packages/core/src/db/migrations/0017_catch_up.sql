-- upgrade path: who still has items to group after an update. A new small table, then one pass over items
-- (the partial index items_unkeyed_idx from 0005 serves it): additive, no rewrite, no API calls. On a 65k-item
-- index from 0.1.1 the insert takes well under a second.
CREATE TABLE IF NOT EXISTS "catch_up" (
	"user_id" text PRIMARY KEY NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" text NOT NULL
);
--> statement-breakpoint
INSERT INTO "catch_up" ("user_id", "reason")
  SELECT DISTINCT "user_id", 'grouping' FROM "items"
  WHERE "keyed_hash" IS DISTINCT FROM "content_hash" AND "deleted_at" IS NULL AND "directory" = false
ON CONFLICT DO NOTHING;

-- audit D pass 2: indexes for the change feed (new items by first seen, changes by time). Built once at the
-- migration: about 0.2 s per 200k items measured on a synthetic index, so a few seconds at 2M; additive only.
CREATE INDEX IF NOT EXISTS "item_changes_user_observed_idx" ON "item_changes" USING btree ("user_id","observed_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_user_first_seen_idx" ON "items" USING btree ("user_id","first_seen_at","id");
-- The first-seen fill that was here moved to backfillFirstSeen (db/client.ts, after migration 0013):
-- dating old rows by their last index or fetch time made re-fetched old records look new.

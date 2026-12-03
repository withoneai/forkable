-- perf round 3: a lane listing ("lane:needs-you", "is:vip") counts its items by tool and kind from this index alone
-- (index-only scan) instead of reading every item of the lane: 120 to 156 ms -> 13 ms at 1M items (166k in the lane).
-- One plain btree, partial (only items with a lane): additive, no rewrite, no backfill, no API calls. Drizzle runs
-- pending migrations in one transaction, so no CONCURRENTLY: reads go on while it builds, writes to items wait.
-- Build time: 0.74 s on a synthetic 1M-item index (15 GB); IF NOT EXISTS makes a rerun a no-op.
CREATE INDEX IF NOT EXISTS "items_user_lane_idx" ON "items" USING btree ("user_id","lane","platform","kind") WHERE deleted_at is null and directory = false and lane is not null;

-- audit E-01, E-02, E-06 (search plans). Indexes only: additive, no table rewrite, no backfill, no API calls.
-- Drizzle runs pending migrations in one transaction, so these are plain CREATE INDEX (CONCURRENTLY cannot run
-- in a transaction): reads go on while they build, writes to items wait. IF NOT EXISTS makes a rerun a no-op.
-- Build time on a synthetic 200k-item index (6.8 GB): 2.7 s in all (title trigrams 1.6 s); an 82k-item index is smaller.
-- 1. the newest live items of a person: a very common word's capped keyword candidates, filter-only pages
CREATE INDEX IF NOT EXISTS "items_user_occurred_idx" ON "items" USING btree ("user_id","occurred_at" DESC NULLS LAST) WHERE deleted_at is null and directory = false;--> statement-breakpoint
-- 2. the title's own words: a keyword candidate arm that keeps title hits under the cap
CREATE INDEX IF NOT EXISTS "items_title_tsv_idx" ON "items" USING gin (to_tsvector('english', search_unaccent(coalesce(title, ''))));--> statement-breakpoint
-- 3. a thread's other items (each result's place in its thread)
CREATE INDEX IF NOT EXISTS "items_source_group_idx" ON "items" USING btree ("source_id","group_key") WHERE group_key is not null;--> statement-breakpoint
-- 4. which kinds each tool holds (read on every vocabulary load)
CREATE INDEX IF NOT EXISTS "items_user_platform_kind_idx" ON "items" USING btree ("user_id","platform","kind") WHERE deleted_at is null and directory = false;--> statement-breakpoint
-- 5. titles by trigram (the title arm's `%`), only where pg_trgm exists: an external database may not allow it.
--    GiST, not GIN: a short common word ("acme") shares trigrams with most titles and a GIN read rechecks them
--    all (0.22 s at 200k); GiST stays at 30 to 50 ms for every word tried
DO $$ DECLARE s text; BEGIN
  SELECT n.nspname INTO s FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm';
  IF s IS NOT NULL THEN
    EXECUTE format('CREATE INDEX IF NOT EXISTS "items_title_trgm_idx" ON "items" USING gist (lower(title) %I.gist_trgm_ops)', s);
  END IF;
END $$;

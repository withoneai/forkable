ALTER TABLE "items" ADD COLUMN "created_at_src" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "occurred_end" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "src_tz" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "date_kind" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "local_date" text;--> statement-breakpoint
-- audit D: no default while adding, so rows from before 0006 keep "unknown" (null) instead of the migration's time;
-- new rows get now(). Every statement here is a catalog change only: no table rewrite, no backfill, safe at any size.
ALTER TABLE "items" ADD COLUMN "first_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "items" ALTER COLUMN "first_seen_at" SET DEFAULT now();
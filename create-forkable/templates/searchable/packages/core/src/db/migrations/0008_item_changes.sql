-- audit D: the change log (append only). A new empty table and two indexes on it: instant at any index size, no backfill.
CREATE TABLE "item_changes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"item_id" text NOT NULL,
	"source_id" text NOT NULL,
	"field" text NOT NULL,
	"old_value" jsonb,
	"new_value" jsonb,
	"changed_at" timestamp with time zone,
	"observed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"basis" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "item_changes_user_idx" ON "item_changes" USING btree ("user_id","id");--> statement-breakpoint
CREATE INDEX "item_changes_item_idx" ON "item_changes" USING btree ("item_id","id");
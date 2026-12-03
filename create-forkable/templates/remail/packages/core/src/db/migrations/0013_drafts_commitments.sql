ALTER TABLE "drafts" ADD COLUMN "brief_appearances" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "drafts" ADD COLUMN "last_brief_date" text;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "commitment" real;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "promised" boolean DEFAULT false NOT NULL;
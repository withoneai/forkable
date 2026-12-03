ALTER TABLE "drafts" ADD COLUMN "options" jsonb;--> statement-breakpoint
ALTER TABLE "drafts" ADD COLUMN "shown" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "gist" text;
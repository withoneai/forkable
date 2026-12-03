ALTER TABLE "briefs" ADD COLUMN "slots" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "brief_times" jsonb;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "notify" jsonb;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "urgent_notified_at" timestamp with time zone;
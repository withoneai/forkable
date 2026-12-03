ALTER TABLE "senders" ADD COLUMN "lane_override_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "senders" ADD COLUMN "never_file" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "senders" ADD COLUMN "never_file_at" timestamp with time zone;
ALTER TABLE "drafts" ADD COLUMN "stale" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "drafts" ADD COLUMN "stale_message_id" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "archive_on_done" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "auto_file" text DEFAULT 'suggest' NOT NULL;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "done_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "auto_file" text;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "filed_by" text;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "filed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "pinned" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "keep_open_message_id" text;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "mirror_checked_at" timestamp with time zone;--> statement-breakpoint
UPDATE "settings" SET "auto_file" = 'on' WHERE "mailbox_id" IN (SELECT "id" FROM "mailboxes" WHERE "source" = 'sample');--> statement-breakpoint
UPDATE "thread_state" SET "done_at" = "updated_at" WHERE "done" = true;

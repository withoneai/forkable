ALTER TABLE "thread_state" ADD COLUMN "matter_key" text;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "matter_stem" text;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "matter_doc" text;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "matter_role" text;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "matter_close" text;--> statement-breakpoint
CREATE INDEX "thread_state_matter_idx" ON "thread_state" USING btree ("mailbox_id","matter_key");
ALTER TABLE "thread_state" ADD COLUMN "money" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "thread_state" ADD COLUMN "thread_phase" text;
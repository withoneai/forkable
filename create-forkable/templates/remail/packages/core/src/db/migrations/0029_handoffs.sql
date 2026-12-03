CREATE TABLE "handoffs" (
	"id" text PRIMARY KEY NOT NULL,
	"mailbox_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"kind" text NOT NULL,
	"goal" text NOT NULL,
	"state" text DEFAULT 'working' NOT NULL,
	"waiting_for" text,
	"next_check_at" timestamp with time zone,
	"summary" text,
	"question" text,
	"draft_id" text,
	"steps" integer DEFAULT 0 NOT NULL,
	"llm_calls" integer DEFAULT 0 NOT NULL,
	"step_limit" integer DEFAULT 12 NOT NULL,
	"seen_message_id" text,
	"seen_count" integer DEFAULT 0 NOT NULL,
	"log" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"returned_at" timestamp with time zone,
	"cleared_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "handoffs" ADD CONSTRAINT "handoffs_mailbox_id_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailboxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handoffs" ADD CONSTRAINT "handoffs_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "handoffs_mailbox_idx" ON "handoffs" USING btree ("mailbox_id","state");--> statement-breakpoint
CREATE INDEX "handoffs_thread_idx" ON "handoffs" USING btree ("thread_id");--> statement-breakpoint
CREATE UNIQUE INDEX "handoffs_live_thread_idx" ON "handoffs" USING btree ("thread_id") WHERE cleared_at is null;
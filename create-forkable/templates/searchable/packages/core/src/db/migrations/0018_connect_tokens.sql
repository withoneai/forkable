-- Token mode (Searchable's default Connect app): one sealed token pair per person. A new small table,
-- additive, no rewrite. Key mode (an own Connect app) never writes to it.
CREATE TABLE IF NOT EXISTS "connect_tokens" (
	"user_id" text PRIMARY KEY NOT NULL,
	"sealed" text,
	"expires_at" timestamp with time zone,
	"connect_user_id" text,
	"ended_at" timestamp with time zone,
	"ended_reason" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connect_tokens_cu_idx" ON "connect_tokens" USING btree ("connect_user_id");

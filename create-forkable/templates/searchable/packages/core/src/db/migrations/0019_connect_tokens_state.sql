-- Audit 6.2 #6 and #9: which Connect app a sealed pair belongs to, and a refresh whose outcome was lost.
-- Two nullable columns on a small table: additive, no rewrite.
ALTER TABLE "connect_tokens" ADD COLUMN IF NOT EXISTS "client_id" text;--> statement-breakpoint
ALTER TABLE "connect_tokens" ADD COLUMN IF NOT EXISTS "refresh_pending_at" timestamp with time zone;

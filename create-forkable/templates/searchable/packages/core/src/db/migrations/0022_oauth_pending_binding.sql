-- Audit 2 H1: a local OAuth request is bound to the session that saw its consent page, the session that
-- approved it with Sign in with One, and the hash of One's OAuth state for that sign-in.
ALTER TABLE "oauth_pending" ADD COLUMN IF NOT EXISTS "viewer_sid" text;--> statement-breakpoint
ALTER TABLE "oauth_pending" ADD COLUMN IF NOT EXISTS "approved_sid" text;--> statement-breakpoint
ALTER TABLE "oauth_pending" ADD COLUMN IF NOT EXISTS "one_state" text;
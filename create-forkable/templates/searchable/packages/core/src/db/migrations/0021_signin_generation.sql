-- Audit 2 H4: sign-in generations. Codes and bearer tokens carry the generation they were made in; a disconnect
-- or a sign-in One ended moves the account to the next one, so nothing made before answers again.
ALTER TABLE "oauth_codes" ADD COLUMN IF NOT EXISTS "generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD COLUMN IF NOT EXISTS "generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "signin_generation" integer DEFAULT 0 NOT NULL;
-- Audit 3 High 6: a browser session carries the account's sign-in generation it was bound at. A real account's
-- session counts only while that is still the account's generation, so retiring a sign-in ends every browser session.
-- Existing sessions take their account's current generation, so nobody signed in now is signed out by the upgrade.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "generation" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "sessions" SET "generation" = "users"."signin_generation" FROM "users" WHERE "users"."id" = "sessions"."user_id";

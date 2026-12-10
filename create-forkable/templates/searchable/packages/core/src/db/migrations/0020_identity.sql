-- Audit 2: stable identity. Which Connect app a sign-in marker was made on (a cu_ id is per app), and one
-- account per One user. The unique index is created only when no two accounts share a One user id yet,
-- so an older database keeps starting; the server notes it when the index is missing.
ALTER TABLE "connect_users" ADD COLUMN IF NOT EXISTS "client_id" text;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT one_user_id FROM users WHERE one_user_id IS NOT NULL AND NOT is_sample GROUP BY one_user_id HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS "users_one_user_id_uq" ON "users" USING btree ("one_user_id") WHERE "users"."one_user_id" is not null and not "users"."is_sample";
  END IF;
END $$;

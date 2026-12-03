ALTER TABLE "thread_state" ADD COLUMN "money_open" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "thread_state" ts SET "money_open" = true
WHERE ts."money" = true
  AND coalesce(ts."thread_phase", '') NOT IN ('resolved_fyi', 'closed_thanks')
  AND NOT coalesce((SELECT m."is_from_me" FROM "messages" m WHERE m."thread_id" = ts."thread_id" ORDER BY m."date" DESC LIMIT 1), false);

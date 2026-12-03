-- A thread the user moved by hand no longer carries Check for what its lane rests on: the move is the confirmation.
-- Rows decided before that rule keep their flag until something re-decides them, so they are put right here, once.
-- Quarantined rows, rows that carry an injection signal, and rows sorted while the usual sorting was down keep theirs.
UPDATE "thread_state" SET "check" = false, "check_reason" = NULL
WHERE "manual_lane" IS NOT NULL AND "check" = true AND "screen" <> 'quarantine'
  AND coalesce("check_reason", '') NOT LIKE '%injection signal%'
  AND coalesce("check_reason", '') NOT LIKE '%sorting was unavailable%';
--> statement-breakpoint
UPDATE "thread_state" SET "check_reason" = 'Borderline: ' || substring("check_reason" from 'an injection signal at [0-9]+%, just under the [0-9]+% quarantine line')
WHERE "manual_lane" IS NOT NULL AND "check" = true AND "screen" <> 'quarantine'
  AND "check_reason" LIKE 'Borderline: %an injection signal at %;%'
  AND substring("check_reason" from 'an injection signal at [0-9]+%, just under the [0-9]+% quarantine line') IS NOT NULL;

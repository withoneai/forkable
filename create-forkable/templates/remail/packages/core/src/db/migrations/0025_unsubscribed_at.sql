ALTER TABLE "senders" ADD COLUMN "unsubscribed_at" timestamp with time zone;--> statement-breakpoint
UPDATE "senders" s SET "unsubscribed_at" = u.at
FROM (
  SELECT m.mailbox_id, lower(m.from_email) AS email, max(ts.done_at) AS at
  FROM "thread_state" ts
  JOIN "messages" m ON m.id = (SELECT m2.id FROM "messages" m2 WHERE m2.thread_id = ts.thread_id AND m2.is_from_me = false ORDER BY m2.date DESC LIMIT 1)
  WHERE ts.done = true AND ts.done_reason = 'Unsubscribed' AND ts.done_at IS NOT NULL
  GROUP BY m.mailbox_id, lower(m.from_email)
) u
WHERE s.mailbox_id = u.mailbox_id AND lower(s.email) = u.email AND s.status = 'screened_out' AND s.unsubscribed_at IS NULL;

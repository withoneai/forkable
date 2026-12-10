-- Audit 4 item 2: own-app grant loss whose retirement failed, retried by the scheduler; the account reads as signed out meanwhile.
CREATE TABLE IF NOT EXISTS "connect_retirements" (
	"user_id" text PRIMARY KEY NOT NULL,
	"reference" text NOT NULL,
	"client_id" text,
	"marker_updated_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

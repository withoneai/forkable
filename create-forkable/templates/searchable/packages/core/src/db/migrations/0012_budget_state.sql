-- E-44: what One said about a person's plan (the limit it reported, a monthly hold), kept across restarts. A new empty table: instant at any size.
CREATE TABLE "one_budget_state" (
	"user_id" text PRIMARY KEY NOT NULL,
	"learned_rpm" integer,
	"learned_at" timestamp with time zone,
	"quota_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "consolidation_links" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"subject" text NOT NULL,
	"a_id" text NOT NULL,
	"b_id" text NOT NULL,
	"rule" text NOT NULL,
	"reason" jsonb NOT NULL,
	"confidence" real NOT NULL,
	"status" text NOT NULL,
	"decided_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "consolidation_vetoes" (
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"a_key" text NOT NULL,
	"b_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "consolidation_vetoes_user_id_kind_a_key_b_key_pk" PRIMARY KEY("user_id","kind","a_key","b_key")
);
--> statement-breakpoint
CREATE TABLE "identity_keys" (
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"item_id" text NOT NULL,
	"strength" text NOT NULL,
	CONSTRAINT "identity_keys_user_id_key_item_id_pk" PRIMARY KEY("user_id","key","item_id")
);
--> statement-breakpoint
CREATE TABLE "thing_members" (
	"item_id" text PRIMARY KEY NOT NULL,
	"thing_id" text NOT NULL,
	"user_id" text NOT NULL,
	"source_id" text NOT NULL,
	"role" text NOT NULL,
	"link_id" text,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "things" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"canonical_item_id" text NOT NULL,
	"title" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"member_count" integer DEFAULT 1 NOT NULL,
	"platforms" text[] DEFAULT '{}'::text[] NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"conflicts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "keyed_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX "consolidation_links_uq" ON "consolidation_links" USING btree ("user_id","subject","a_id","b_id","rule");--> statement-breakpoint
CREATE INDEX "consolidation_links_a_idx" ON "consolidation_links" USING btree ("user_id","a_id");--> statement-breakpoint
CREATE INDEX "consolidation_links_b_idx" ON "consolidation_links" USING btree ("user_id","b_id");--> statement-breakpoint
CREATE INDEX "consolidation_links_status_idx" ON "consolidation_links" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "identity_keys_item_idx" ON "identity_keys" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "thing_members_thing_idx" ON "thing_members" USING btree ("thing_id");--> statement-breakpoint
CREATE INDEX "thing_members_user_idx" ON "thing_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "things_user_kind_idx" ON "things" USING btree ("user_id","kind","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "items_unkeyed_idx" ON "items" USING btree ("user_id") WHERE "items"."keyed_hash" is distinct from "items"."content_hash";
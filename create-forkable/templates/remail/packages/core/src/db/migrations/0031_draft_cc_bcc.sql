ALTER TABLE "drafts" ADD COLUMN "cc" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "drafts" ADD COLUMN "bcc" jsonb DEFAULT '[]'::jsonb NOT NULL;
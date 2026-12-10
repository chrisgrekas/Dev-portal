ALTER TABLE "rules" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "archived_at" timestamp with time zone;
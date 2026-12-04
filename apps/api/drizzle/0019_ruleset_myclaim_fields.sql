CREATE TYPE "public"."ruleset_moment" AS ENUM('before', 'after');--> statement-breakpoint
CREATE TYPE "public"."ruleset_trigger" AS ENUM('event', 'status_change');--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "trigger_type" "ruleset_trigger";--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "moment" "ruleset_moment";--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "valid_for" text;--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "library" text;--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "all_workflows" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "triggering_roles" "customer_type"[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "clear_traffic_light" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "relevant_for_invoicing" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Backfill: όσα rulesets τρέχουν σε βήματα → συγκεκριμένα workflows + αλλαγή κατάστασης, όσα έχουν trigger κείμενο → event
UPDATE "rulesets" SET "all_workflows" = false, "trigger_type" = 'status_change'
  WHERE EXISTS (SELECT 1 FROM "ruleset_steps" s WHERE s."ruleset_id" = "rulesets"."id");--> statement-breakpoint
UPDATE "rulesets" SET "trigger_type" = 'event' WHERE "trigger_type" IS NULL AND "trigger" IS NOT NULL;

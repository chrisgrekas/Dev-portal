-- Τα πεδία «Set of rules» γίνονται ελεύθερο κείμενο, γραμμένα όπως στο myClaim.
-- Οι παλιές τιμές μετατρέπονται στο κείμενο που έδειχνε το UI.
ALTER TABLE "rulesets" ALTER COLUMN "trigger_type" SET DATA TYPE text USING (
  CASE "trigger_type"::text WHEN 'event' THEN 'triggered by an event' WHEN 'status_change' THEN 'triggered by a status change' END);--> statement-breakpoint
ALTER TABLE "rulesets" ALTER COLUMN "moment" SET DATA TYPE text USING (
  CASE "moment"::text WHEN 'before' THEN 'before the action' WHEN 'after' THEN 'after the action' END);--> statement-breakpoint
-- array → κείμενο: δεν επιτρέπεται subquery στο USING, οπότε μέσω προσωρινής στήλης
ALTER TABLE "rulesets" ADD COLUMN "triggering_roles_txt" text;--> statement-breakpoint
UPDATE "rulesets" SET "triggering_roles_txt" = CASE
  WHEN cardinality("triggering_roles") = 0 THEN 'All available roles'
  ELSE array_to_string(ARRAY(SELECT initcap(replace(r::text, '_', ' ')) FROM unnest("triggering_roles") r), ', ') END;--> statement-breakpoint
ALTER TABLE "rulesets" DROP COLUMN "triggering_roles";--> statement-breakpoint
ALTER TABLE "rulesets" RENAME COLUMN "triggering_roles_txt" TO "triggering_roles";--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "network" text;--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "workflows" text;--> statement-breakpoint
UPDATE "rulesets" SET "workflows" = 'Apply to all workflows' WHERE "all_workflows";--> statement-breakpoint
DROP TYPE "public"."ruleset_moment";--> statement-breakpoint
DROP TYPE "public"."ruleset_trigger";

ALTER TABLE "rulesets" ADD COLUMN "myclaim_id" text;--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "extra" jsonb;--> statement-breakpoint
ALTER TABLE "rulesets" ADD CONSTRAINT "rulesets_myclaim_id_unique" UNIQUE("myclaim_id");
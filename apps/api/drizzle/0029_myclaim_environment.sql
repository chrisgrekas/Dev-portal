ALTER TABLE "rules" DROP CONSTRAINT "rules_myclaim_id_unique";--> statement-breakpoint
ALTER TABLE "rulesets" DROP CONSTRAINT "rulesets_myclaim_id_unique";--> statement-breakpoint
ALTER TABLE "rules" ADD COLUMN "myclaim_env" text DEFAULT 'prod' NOT NULL;--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "environment_id" integer;--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "myclaim_env" text DEFAULT 'prod' NOT NULL;--> statement-breakpoint
ALTER TABLE "workflows" ADD COLUMN "myclaim_env" text DEFAULT 'prod' NOT NULL;--> statement-breakpoint
ALTER TABLE "rulesets" ADD CONSTRAINT "rulesets_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rules_myclaim_unique" ON "rules" USING btree ("myclaim_env","myclaim_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rulesets_myclaim_unique" ON "rulesets" USING btree ("myclaim_env","myclaim_id");--> statement-breakpoint
INSERT INTO "environments" ("name") VALUES ('test'), ('prod') ON CONFLICT ("name") DO NOTHING;--> statement-breakpoint
-- Μέχρι εδώ ο σελιδοδείκτης έτρεχε μόνο στο www.dat.de: ό,τι έχει myClaim ID είναι του prod.
-- Όπου κάποιος έχει ήδη βάλει περιβάλλον, μένει όπως είναι.
INSERT INTO "rule_environments" ("rule_id", "environment_id")
  SELECT r."id", e."id" FROM "rules" r JOIN "environments" e ON e."name" = 'prod'
  WHERE r."myclaim_id" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "rule_environments" x WHERE x."rule_id" = r."id");--> statement-breakpoint
UPDATE "rulesets" SET "environment_id" = (SELECT "id" FROM "environments" WHERE "name" = 'prod') WHERE "myclaim_id" IS NOT NULL;--> statement-breakpoint
UPDATE "workflows" SET "environment_id" = (SELECT "id" FROM "environments" WHERE "name" = 'prod') WHERE "myclaim_id" IS NOT NULL AND "environment_id" IS NULL;

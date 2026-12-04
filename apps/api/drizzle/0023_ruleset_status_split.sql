ALTER TABLE "rulesets" ADD COLUMN "apply_only_on_valid_status" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Legacy «Status / Event» (στήλη trigger): ό,τι είναι όνομα status γίνεται σύνδεση με βήμα workflow (ruleset_steps).
-- Τιμές: όλα τα "..." μετά από «status =», αλλιώς ολόκληρο το κείμενο. Ταίριασμα trimmed, χωρίς πεζά/κεφαλαία,
-- στα βήματα των workflows του πελάτη του ruleset (χωρίς πελάτη → όλα τα workflows εκτός αιτημάτων).
CREATE TEMP TABLE "legacy_status_vals" ON COMMIT DROP AS
  SELECT r."id" AS rid, lower(trim(m[1])) AS v
    FROM "rulesets" r, regexp_matches(r."trigger", '"([^"]+)"', 'g') m
    WHERE r."trigger" ~* '^\s*status\s*='
  UNION
  SELECT r."id", lower(trim(r."trigger")) FROM "rulesets" r
    WHERE r."trigger" IS NOT NULL AND r."trigger" !~* '^\s*status\s*=';--> statement-breakpoint
CREATE TEMP TABLE "legacy_status_matches" ON COMMIT DROP AS
  SELECT DISTINCT v.rid, v.v, ws."id" AS sid
    FROM "legacy_status_vals" v
    JOIN "workflow_steps" ws ON lower(trim(ws."name")) = v.v
    JOIN "workflows" w ON w."id" = ws."workflow_id"
    WHERE EXISTS (
        SELECT 1 FROM "ruleset_customers" rc JOIN "workflow_customers" wc ON wc."customer_id" = rc."customer_id"
        WHERE rc."ruleset_id" = v.rid AND wc."workflow_id" = w."id")
      OR (NOT EXISTS (SELECT 1 FROM "ruleset_customers" rc WHERE rc."ruleset_id" = v.rid) AND w."request_id" IS NULL);--> statement-breakpoint
INSERT INTO "ruleset_steps" ("ruleset_id", "step_id")
  SELECT DISTINCT rid, sid FROM "legacy_status_matches" ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Το κείμενο σβήνεται ΜΟΝΟ αν ταίριαξαν όλες οι τιμές· αλλιώς μένει ως Event (δεν χάνεται τίποτα)
UPDATE "rulesets" r SET "trigger" = NULL
  WHERE EXISTS (SELECT 1 FROM "legacy_status_matches" m WHERE m.rid = r."id")
    AND NOT EXISTS (
      SELECT 1 FROM "legacy_status_vals" v WHERE v.rid = r."id"
        AND NOT EXISTS (SELECT 1 FROM "legacy_status_matches" m WHERE m.rid = v.rid AND m.v = v.v));

CREATE TABLE "ruleset_customers" (
	"ruleset_id" integer NOT NULL,
	"customer_id" integer NOT NULL,
	CONSTRAINT "ruleset_customers_ruleset_id_customer_id_pk" PRIMARY KEY("ruleset_id","customer_id")
);
--> statement-breakpoint
ALTER TABLE "rulesets" ADD COLUMN "trigger" text;--> statement-breakpoint
ALTER TABLE "ruleset_customers" ADD CONSTRAINT "ruleset_customers_ruleset_id_rulesets_id_fk" FOREIGN KEY ("ruleset_id") REFERENCES "public"."rulesets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ruleset_customers" ADD CONSTRAINT "ruleset_customers_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;
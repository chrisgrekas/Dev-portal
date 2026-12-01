CREATE TABLE "customer_associations" (
	"customer_id" integer NOT NULL,
	"associated_number" text NOT NULL,
	CONSTRAINT "customer_associations_customer_id_associated_number_pk" PRIMARY KEY("customer_id","associated_number"),
	CONSTRAINT "associated_number_7_digits" CHECK ("customer_associations"."associated_number" ~ '^[0-9]{7}$')
);
--> statement-breakpoint
ALTER TABLE "customer_associations" ADD CONSTRAINT "customer_associations_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_associations_number_idx" ON "customer_associations" USING btree ("associated_number");
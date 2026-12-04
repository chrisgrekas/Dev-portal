CREATE TABLE "customer_products" (
	"customer_id" integer NOT NULL,
	"product_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_products_customer_id_product_id_pk" PRIMARY KEY("customer_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "customer_products" ADD CONSTRAINT "customer_products_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_products" ADD CONSTRAINT "customer_products_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_products_product_idx" ON "customer_products" USING btree ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "products_name_lower_unique" ON "products" USING btree (lower("name"));--> statement-breakpoint
-- Αρχικά προϊόντα. Το ON CONFLICT πάνω στο lower(name) τα κάνει idempotent.
INSERT INTO "products" ("name") VALUES ('AI Calculation'), ('Deeplink'), ('SPO'), ('Youcit') ON CONFLICT ((lower("name"))) DO NOTHING;

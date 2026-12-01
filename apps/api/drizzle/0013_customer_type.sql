CREATE TYPE "public"."customer_type" AS ENUM('fleet', 'manufacturer', 'expert', 'insurance', 'bodyshop', 'other_partner');--> statement-breakpoint
-- Οι υπάρχοντες πελάτες παίρνουν προσωρινά 'other_partner'. Μετά αφαιρείται το default,
-- ώστε κάθε νέος πελάτης να πρέπει να έχει ρόλο.
ALTER TABLE "customers" ADD COLUMN "type" "customer_type" DEFAULT 'other_partner' NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ALTER COLUMN "type" DROP DEFAULT;

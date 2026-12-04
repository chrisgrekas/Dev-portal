ALTER TABLE "customers" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "description_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "description_updated_by" text;
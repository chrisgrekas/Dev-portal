CREATE TYPE "public"."step_color" AS ENUM('blue', 'green', 'orange', 'red', 'purple', 'gray');--> statement-breakpoint
CREATE TYPE "public"."step_shape" AS ENUM('terminal', 'process', 'decision');--> statement-breakpoint
ALTER TABLE "workflow_steps" ADD COLUMN "shape" "step_shape";--> statement-breakpoint
ALTER TABLE "workflow_steps" ADD COLUMN "color" "step_color";
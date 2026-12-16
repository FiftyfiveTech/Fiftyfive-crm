ALTER TABLE "leads" ALTER COLUMN "stage" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "leads" ALTER COLUMN "stage" SET DEFAULT 'NEW'::text;--> statement-breakpoint
UPDATE "leads" SET "stage" = 'NEW' WHERE "stage" = 'CONTACTED';--> statement-breakpoint
UPDATE "leads" SET "stage" = 'PROPOSAL' WHERE "stage" = 'NEGOTIATION';--> statement-breakpoint
DROP TYPE "public"."stage";--> statement-breakpoint
CREATE TYPE "public"."stage" AS ENUM('NEW', 'ENGAGED', 'MEETING', 'PROPOSAL', 'WON', 'LOST');--> statement-breakpoint
ALTER TABLE "leads" ALTER COLUMN "stage" SET DEFAULT 'NEW'::"public"."stage";--> statement-breakpoint
ALTER TABLE "leads" ALTER COLUMN "stage" SET DATA TYPE "public"."stage" USING "stage"::"public"."stage";
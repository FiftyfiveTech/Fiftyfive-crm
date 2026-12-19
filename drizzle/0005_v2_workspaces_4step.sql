CREATE TYPE "public"."workspace" AS ENUM('SOFTWARE', 'GAMING');--> statement-breakpoint
ALTER TYPE "public"."prospect_status" ADD VALUE 'MARKETING' BEFORE 'BOUNCED';--> statement-breakpoint
CREATE TABLE "invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"role" "role" DEFAULT 'REP' NOT NULL,
	"workspaces" "workspace"[] NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "icp_lists" ADD COLUMN "workspace" "workspace" DEFAULT 'SOFTWARE' NOT NULL;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "workspace" "workspace" DEFAULT 'SOFTWARE' NOT NULL;--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "scheduled_for" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "prospects" ADD COLUMN "workspace" "workspace" DEFAULT 'SOFTWARE' NOT NULL;--> statement-breakpoint
ALTER TABLE "prospects" ADD COLUMN "email_done_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "prospects" ADD COLUMN "linkedin_done_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "prospects" ADD COLUMN "step_done_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "prospects" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sequence_steps" ADD COLUMN "linkedin_name" text;--> statement-breakpoint
ALTER TABLE "sequence_steps" ADD COLUMN "linkedin_body" text;--> statement-breakpoint
ALTER TABLE "sequences" ADD COLUMN "workspace" "workspace" DEFAULT 'SOFTWARE' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "workspaces" "workspace"[] DEFAULT ARRAY['SOFTWARE']::workspace[] NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "status" text DEFAULT 'ACTIVE' NOT NULL;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invites_token_idx" ON "invites" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "invites_email_idx" ON "invites" USING btree ("email");--> statement-breakpoint
CREATE INDEX "leads_workspace_idx" ON "leads" USING btree ("workspace");--> statement-breakpoint
CREATE INDEX "prospects_workspace_idx" ON "prospects" USING btree ("workspace","status");--> statement-breakpoint
-- One-time reset requested by the owner when the 4-step sequence went live: clear all ICP data
-- (lists, prospects, their sequence progress and outreach email records) and the old 6-step sequences.
-- Leads, pipeline, follow-ups, users, mailboxes and settings are kept.
UPDATE "leads" SET "icp_list_id" = NULL WHERE "icp_list_id" IS NOT NULL;--> statement-breakpoint
DELETE FROM "outbox";--> statement-breakpoint
DELETE FROM "touches";--> statement-breakpoint
DELETE FROM "prospects";--> statement-breakpoint
DELETE FROM "icp_lists";--> statement-breakpoint
DELETE FROM "sequence_steps";--> statement-breakpoint
DELETE FROM "sequences";--> statement-breakpoint
-- Background sending: at most one email per mailbox per run, so nothing goes out in bursts.
UPDATE "mailboxes" SET "per_run_limit" = 1;--> statement-breakpoint
-- Admins can use both workspaces.
UPDATE "users" SET "workspaces" = ARRAY['SOFTWARE','GAMING']::workspace[] WHERE "role" = 'ADMIN';

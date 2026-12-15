CREATE TABLE "eval_dataset_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_kind" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"owner_name" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"plan_id" text NOT NULL,
	"dataset_version" text NOT NULL,
	"scorer_version" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"failure" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"settled_attempts" integer DEFAULT 0 NOT NULL,
	"known_attempts" integer DEFAULT 0 NOT NULL,
	"known_usd" double precision DEFAULT 0 NOT NULL,
	"metrics" jsonb,
	"configuration" jsonb NOT NULL,
	"planned_requests" integer NOT NULL,
	"max_attempts" integer NOT NULL,
	"case_count" integer NOT NULL,
	"input_count" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "eval_review_evidence" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"fixture" jsonb NOT NULL,
	"skill_ids" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "eval_run_results" (
	"run_id" uuid NOT NULL,
	"input_id" text NOT NULL,
	"result" jsonb NOT NULL,
	CONSTRAINT "eval_run_results_run_id_input_id_pk" PRIMARY KEY("run_id","input_id")
);
--> statement-breakpoint
ALTER TABLE "eval_cases" ADD COLUMN "state" text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_cases" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "eval_cases" ADD COLUMN "source_finding_id" uuid;--> statement-breakpoint
ALTER TABLE "eval_cases" ADD COLUMN "source" jsonb;--> statement-breakpoint
ALTER TABLE "eval_cases" ADD COLUMN "fixture" jsonb;--> statement-breakpoint
ALTER TABLE "eval_dataset_runs" ADD CONSTRAINT "eval_dataset_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_review_evidence" ADD CONSTRAINT "eval_review_evidence_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eval_run_results" ADD CONSTRAINT "eval_run_results_run_id_eval_dataset_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."eval_dataset_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "eval_dataset_runs_request_unique" ON "eval_dataset_runs" USING btree ("workspace_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "eval_dataset_runs_active_unique" ON "eval_dataset_runs" USING btree ("workspace_id") WHERE status in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "eval_dataset_runs_history_idx" ON "eval_dataset_runs" USING btree ("workspace_id","created_at","id");--> statement-breakpoint
CREATE INDEX "eval_dataset_runs_owner_idx" ON "eval_dataset_runs" USING btree ("workspace_id","owner_kind","owner_id","created_at","id");--> statement-breakpoint
CREATE INDEX "eval_cases_owner_idx" ON "eval_cases" USING btree ("workspace_id","owner_kind","owner_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "eval_cases_source_unique" ON "eval_cases" USING btree ("workspace_id","owner_kind","owner_id","source_finding_id");
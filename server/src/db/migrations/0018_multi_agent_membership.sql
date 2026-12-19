ALTER TABLE "agent_runs" ADD COLUMN "multi_agent_run_id" uuid CONSTRAINT "agent_runs_multi_agent_run_id_multi_agent_runs_id_fk" REFERENCES "multi_agent_runs"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "launch_agent_id" uuid;
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "launch_agent_name" text;
--> statement-breakpoint
CREATE INDEX "agent_runs_multi_agent_run_idx" ON "agent_runs" ("multi_agent_run_id");

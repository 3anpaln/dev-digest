CREATE TABLE "project_agent_context" (
	"workspace_id" uuid NOT NULL,
	"repo_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"paths" text[] NOT NULL,
	CONSTRAINT "project_agent_context_workspace_id_repo_id_agent_id_pk" PRIMARY KEY("workspace_id","repo_id","agent_id")
);
--> statement-breakpoint
CREATE TABLE "project_context_drafts" (
	"workspace_id" uuid NOT NULL,
	"repo_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"path" text NOT NULL,
	"content" text NOT NULL,
	"base_revision" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "project_context_drafts_workspace_id_repo_id_author_id_path_pk" PRIMARY KEY("workspace_id","repo_id","author_id","path")
);
--> statement-breakpoint
CREATE TABLE "project_skill_context" (
	"workspace_id" uuid NOT NULL,
	"repo_id" uuid NOT NULL,
	"skill_id" uuid NOT NULL,
	"paths" text[] NOT NULL,
	CONSTRAINT "project_skill_context_workspace_id_repo_id_skill_id_pk" PRIMARY KEY("workspace_id","repo_id","skill_id")
);
--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "base_sha" text;--> statement-breakpoint
CREATE UNIQUE INDEX "repos_ws_id_uq" ON "repos" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "agents_ws_id_uq" ON "agents" USING btree ("workspace_id","id");--> statement-breakpoint
ALTER TABLE "project_agent_context" ADD CONSTRAINT "project_agent_context_repo_fk" FOREIGN KEY ("workspace_id","repo_id") REFERENCES "public"."repos"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_agent_context" ADD CONSTRAINT "project_agent_context_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_context_drafts" ADD CONSTRAINT "project_context_drafts_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_context_drafts" ADD CONSTRAINT "project_context_drafts_repo_fk" FOREIGN KEY ("workspace_id","repo_id") REFERENCES "public"."repos"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_skill_context" ADD CONSTRAINT "project_skill_context_skill_id_skills_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_skill_context" ADD CONSTRAINT "project_skill_context_repo_fk" FOREIGN KEY ("workspace_id","repo_id") REFERENCES "public"."repos"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_agent_context_agent_idx" ON "project_agent_context" USING btree ("workspace_id","agent_id");--> statement-breakpoint
CREATE INDEX "project_context_drafts_author_idx" ON "project_context_drafts" USING btree ("author_id");--> statement-breakpoint
CREATE INDEX "project_skill_context_skill_idx" ON "project_skill_context" USING btree ("skill_id");

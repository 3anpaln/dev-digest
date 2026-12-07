ALTER TABLE "pull_requests" ADD COLUMN "snapshot_base_sha" text;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD COLUMN "snapshot_head_sha" text;--> statement-breakpoint
ALTER TABLE "pr_files" ADD COLUMN "status" text;--> statement-breakpoint
ALTER TABLE "pr_files" ADD COLUMN "blob_owner" text;--> statement-breakpoint
ALTER TABLE "pr_files" ADD COLUMN "blob_repo" text;--> statement-breakpoint
ALTER TABLE "pr_files" ADD COLUMN "blob_revision" text;

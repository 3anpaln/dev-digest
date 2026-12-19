import { pgTable, uuid, text, integer, timestamp, doublePrecision, uniqueIndex } from 'drizzle-orm/pg-core';
import { agents } from './agents';
import { workspaces } from './core';
import { agentRuns } from './runs';

export const ciInstallations = pgTable('ci_installations', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  repo: text('repo').notNull(),
  targetType: text('target_type', { enum: ['gha', 'circle', 'jenkins', 'cli'] }).notNull(),
  installedAt: timestamp('installed_at', { withTimezone: true }).defaultNow().notNull(),
  status: text('status').notNull().default('pr_open'),
  baseBranch: text('base_branch').notNull().default('main'),
  workflowVersion: text('workflow_version').notNull().default('1'),
  prUrl: text('pr_url'),
  triggers: text('triggers').notNull().default('opened,synchronize'),
  postAs: text('post_as').notNull().default('github_review'),
  workflowYaml: text('workflow_yaml'),
}, (t) => [uniqueIndex('ci_installations_workspace_repo_uq').on(t.workspaceId, t.repo)]);

export const ciRuns = pgTable('ci_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  agentRunId: uuid('agent_run_id').references(() => agentRuns.id, { onDelete: 'cascade' }),
  ciInstallationId: uuid('ci_installation_id').references(() => ciInstallations.id, {
    onDelete: 'set null',
  }),
  prNumber: integer('pr_number'),
  ranAt: timestamp('ran_at', { withTimezone: true }),
  status: text('status'),
  findingsCount: integer('findings_count'),
  costUsd: doublePrecision('cost_usd'),
  githubUrl: text('github_url'),
  source: text('source'),
  verdict: text('verdict'),
  durationMs: integer('duration_ms'),
  jobUrl: text('job_url'),
  runKey: text('run_key'),
}, (t) => [uniqueIndex('ci_runs_run_key_uq').on(t.runKey)]);

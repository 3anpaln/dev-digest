import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, integer, boolean, jsonb, timestamp, doublePrecision, uniqueIndex, index, primaryKey } from 'drizzle-orm/pg-core';
import { workspaces } from './core';
import { pullRequests } from './pulls';
import { agentRuns } from './runs';
import type { L06Experiment, L06Settings } from '@devdigest/shared';

// ============================================================ Eval / Conformance / Compose

export const evalCases = pgTable('eval_cases', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  ownerKind: text('owner_kind', { enum: ['skill', 'agent'] }).notNull(),
  ownerId: uuid('owner_id').notNull(),
  name: text('name').notNull(),
  inputDiff: text('input_diff'),
  inputFiles: jsonb('input_files'),
  inputMeta: jsonb('input_meta'),
  expectedOutput: jsonb('expected_output'),
  notes: text('notes'),
  state: text('state', { enum: ['legacy', 'draft', 'active', 'archived_legacy', 'archived_draft', 'archived_active'] })
    .notNull().default('legacy'),
  revision: integer('revision').notNull().default(1),
  sourceFindingId: uuid('source_finding_id'),
  source: jsonb('source'),
  fixture: jsonb('fixture'),
}, (t) => ({
  ownerIndex: index('eval_cases_owner_idx').on(t.workspaceId, t.ownerKind, t.ownerId, t.id),
  sourceIndex: uniqueIndex('eval_cases_source_unique').on(t.workspaceId, t.ownerKind, t.ownerId, t.sourceFindingId),
}));

export const evalReviewEvidence = pgTable('eval_review_evidence', {
  runId: uuid('run_id').primaryKey().references(() => agentRuns.id, { onDelete: 'cascade' }),
  fixture: jsonb('fixture').notNull(),
  skillIds: jsonb('skill_ids').$type<string[]>().notNull(),
});

export const evalDatasetRuns = pgTable('eval_dataset_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  ownerKind: text('owner_kind', { enum: ['skill', 'agent'] }).notNull(),
  ownerId: uuid('owner_id').notNull(),
  ownerName: text('owner_name').notNull(),
  agentId: uuid('agent_id').notNull(),
  requestId: uuid('request_id').notNull(),
  planId: text('plan_id').notNull(),
  datasetVersion: text('dataset_version').notNull(),
  scorerVersion: text('scorer_version').notNull(),
  snapshot: jsonb('snapshot').notNull(),
  status: text('status', { enum: ['queued', 'running', 'completed', 'failed'] }).notNull().default('queued'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  failure: text('failure'),
  attempts: integer('attempts').notNull().default(0),
  settledAttempts: integer('settled_attempts').notNull().default(0),
  knownAttempts: integer('known_attempts').notNull().default(0),
  knownUsd: doublePrecision('known_usd').notNull().default(0),
  metrics: jsonb('metrics'),
  configuration: jsonb('configuration').notNull(),
  plannedRequests: integer('planned_requests').notNull(),
  maxAttempts: integer('max_attempts').notNull(),
  caseCount: integer('case_count').notNull(),
  inputCount: integer('input_count').notNull(),
}, (t) => ({
  requestIndex: uniqueIndex('eval_dataset_runs_request_unique').on(t.workspaceId, t.requestId),
  activeIndex: uniqueIndex('eval_dataset_runs_active_unique').on(t.workspaceId)
    .where(sql.raw("status in ('queued', 'running')")),
  historyIndex: index('eval_dataset_runs_history_idx').on(t.workspaceId, t.createdAt, t.id),
  ownerIndex: index('eval_dataset_runs_owner_idx').on(t.workspaceId, t.ownerKind, t.ownerId, t.createdAt, t.id),
}));

export const evalRunResults = pgTable('eval_run_results', {
  runId: uuid('run_id').notNull().references(() => evalDatasetRuns.id, { onDelete: 'cascade' }),
  inputId: text('input_id').notNull(),
  result: jsonb('result').notNull(),
}, (t) => ({ pk: primaryKey({ columns: [t.runId, t.inputId] }) }));

export const l06WorkspaceSettings = pgTable('l06_workspace_settings', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  settings: jsonb('settings').$type<L06Settings>().notNull(),
});

export const l06Experiments = pgTable('l06_experiments', {
  id: uuid('id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  requestId: uuid('request_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  deadline: timestamp('deadline', { withTimezone: true }).notNull(),
  status: text('status').$type<L06Experiment['status']>().notNull(),
  revision: integer('revision').notNull().default(0),
  evidence: jsonb('evidence').$type<Omit<L06Experiment, 'id' | 'createdAt' | 'status'>>().notNull(),
}, (t) => ({
  requestIndex: uniqueIndex('l06_experiments_request_unique').on(t.workspaceId, t.requestId),
  activeIndex: uniqueIndex('l06_experiments_active_unique').on(t.workspaceId)
    .where(sql.raw("status in ('queued', 'running')")),
  latestIndex: index('l06_experiments_latest_idx').on(t.workspaceId, t.createdAt, t.id),
}));

export const evalRuns = pgTable('eval_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  caseId: uuid('case_id')
    .notNull()
    .references(() => evalCases.id, { onDelete: 'cascade' }),
  ranAt: timestamp('ran_at', { withTimezone: true }).defaultNow().notNull(),
  actualOutput: jsonb('actual_output'),
  pass: boolean('pass'),
  recall: doublePrecision('recall'),
  precision: doublePrecision('precision'),
  citationAccuracy: doublePrecision('citation_accuracy'),
  durationMs: integer('duration_ms'),
  costUsd: doublePrecision('cost_usd'),
});

export const conformanceChecks = pgTable('conformance_checks', {
  id: uuid('id').primaryKey().defaultRandom(),
  prId: uuid('pr_id')
    .notNull()
    .references(() => pullRequests.id, { onDelete: 'cascade' }),
  specId: text('spec_id').notNull(),
  completenessPct: doublePrecision('completeness_pct'),
  items: jsonb('items'),
});

export const composedReviews = pgTable('composed_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  prId: uuid('pr_id')
    .notNull()
    .references(() => pullRequests.id, { onDelete: 'cascade' }),
  body: text('body').notNull(),
  verdict: text('verdict'),
  postedAt: timestamp('posted_at', { withTimezone: true }),
  githubReviewId: text('github_review_id'),
});

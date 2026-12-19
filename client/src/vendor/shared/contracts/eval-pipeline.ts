import { z } from 'zod';
import { Finding } from './findings.js';
import { EvalOwnerKind, Provider, ReviewStrategy } from './knowledge.js';

export const EvalDatasetOwner = z.object({ kind: EvalOwnerKind, id: z.string().uuid() });
export type EvalDatasetOwner = z.infer<typeof EvalDatasetOwner>;

const EvalFilePath = z.string().min(1).max(1024).refine((file) =>
    !file.startsWith('/') && !file.includes('\\') && !file.includes(':') &&
    !file.split('/').some((part) => !part || part === '.' || part === '..') &&
    !/[\x00-\x1f\x7f]/.test(file), 'Use a repository-relative path');
const EvalLine = z.number().int().positive().max(2147483647);
const EvalLocation = z.object({
  file: EvalFilePath,
  startLine: EvalLine,
  endLine: EvalLine.optional(),
});
export const EvalExpectation = z.union([
  EvalLocation.extend({ kind: z.enum(['must_find', 'must_not_flag']) }).strict()
    .transform((value) => ({ ...value, endLine: value.endLine ?? value.startLine }))
    .refine((value) => value.endLine >= value.startLine, 'End line must be at or after start line'),
  z.object({ kind: z.literal('clean') }).strict(),
]);
export type EvalExpectation = z.infer<typeof EvalExpectation>;

export const EvalFixture = z.object({
  rawDiff: z.string().min(1).max(524288),
  metadata: z.object({
    title: z.string().max(1000).optional(),
    description: z.string().max(32000).optional(),
    repoId: z.string().uuid().optional(),
    prId: z.string().uuid().optional(),
    number: z.number().int().positive().optional(),
    baseSha: z.string().nullish(),
    headSha: z.string().optional(),
    revisionSource: z.enum(['git-commits', 'pr-snapshot']).optional(),
  }),
  context: z.object({
    task: z.string().optional(),
    callers: z.string().optional(),
    repoMap: z.string().optional(),
    intent: z.object({
      summary: z.string(),
      in_scope: z.array(z.string()),
      out_of_scope: z.array(z.string()),
      confidence: z.enum(['low', 'medium', 'high']),
    }).optional(),
    projectContext: z.array(z.object({
      path: z.string(),
      content: z.string(),
    })).optional(),
  }),
  omissions: z.array(z.string()),
});
export type EvalFixture = z.infer<typeof EvalFixture>;

export const EvalSource = z.object({
  findingId: z.string().uuid(),
  agentId: z.string().uuid(),
  runId: z.string().uuid(),
  decision: z.enum(['accepted', 'dismissed']),
  decidedAt: z.string(),
});
export type EvalSource = z.infer<typeof EvalSource>;

const caseFields = z.object({
  name: z.string().trim().min(1).max(200),
  expectation: EvalExpectation,
  notes: z.string().max(4000).optional(),
});
export const EvalCaseWrite = caseFields;
export const EvalManualCase = caseFields.extend({
  owner: EvalDatasetOwner,
  rawDiff: EvalFixture.shape.rawDiff,
  title: z.string().max(1000).optional(),
  description: z.string().max(32000).optional(),
});
export const EvalManualCasePreviewInput = EvalManualCase.pick({ owner: true, rawDiff: true, title: true, description: true });
export type EvalManualCasePreviewInput = z.infer<typeof EvalManualCasePreviewInput>;
export const EvalManualCasePreview = z.object({
  files: z.array(z.object({
    path: EvalFilePath,
    rawRange: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]),
    spans: z.array(z.object({ startLine: EvalLine, endLine: EvalLine })).nonempty(),
  })),
});
export type EvalManualCasePreview = z.infer<typeof EvalManualCasePreview>;
export const EvalCaseEdit = caseFields.extend({ revision: z.number().int().positive() });
export const EvalCaseConfirm = z.object({ revision: z.number().int().positive() });
export const EvalCaseArchive = EvalCaseConfirm.extend({ archived: z.boolean() });
export const EvalConversion = z.object({ owner: EvalDatasetOwner, source: EvalSource });
export const EvalCaseSummary = z.object({
  id: z.string().uuid(),
  owner: EvalDatasetOwner,
  name: z.string(),
  revision: z.number().int(),
  state: z.enum(['draft', 'active', 'legacy', 'archived']),
  expectation: EvalExpectation.nullable(),
  source: EvalSource.nullable(),
  notes: z.string().nullable(),
  inLatestRun: z.boolean().optional(),
  latest: z.object({
    runId: z.string().uuid(), revision: z.number().int(), passed: z.boolean(), ranAt: z.string().datetime().optional(),
  }).nullable(),
});
export type EvalCaseSummary = z.infer<typeof EvalCaseSummary>;
export const EvalCaseDetail = EvalCaseSummary.extend({
  fixture: EvalFixture.nullable(),
  legacy: z.object({
    rawDiff: z.string().nullable(),
    expectedOutput: z.unknown(),
    runs: z.array(z.object({
      id: z.string().uuid(), ranAt: z.string(), passed: z.boolean().nullable(),
      recall: z.number().nullable(), precision: z.number().nullable(), costUsd: z.number().nullable(),
      actualOutput: z.unknown(),
    })),
  }).optional(),
});
export type EvalCaseDetail = z.infer<typeof EvalCaseDetail>;
export const EvalFindingPreview = z.object({
  source: EvalSource,
  name: z.string(),
  expectation: EvalExpectation,
  state: z.enum(['draft', 'active']),
  fixture: EvalFixture,
  destinations: z.array(EvalDatasetOwner.extend({ name: z.string() })),
});
export type EvalFindingPreview = z.infer<typeof EvalFindingPreview>;

export const EvalModel = z.object({ provider: Provider, model: z.string().min(1).max(300) });
export type EvalModel = z.infer<typeof EvalModel>;
export const EvalRunOptions = z.object({
  owner: EvalDatasetOwner.optional(),
  baselineId: z.string().uuid().optional(),
  caseIds: z.array(z.string().uuid()).min(1).max(100)
    .refine((ids) => new Set(ids).size === ids.length, 'Select each case only once').optional(),
  model: EvalModel.optional(),
  useSavedModel: z.boolean().optional(),
  allowRetry: z.boolean().default(false),
}).refine((value) => !value.model || !value.useSavedModel, 'Select only one model')
  .refine((value) => !value.baselineId || !value.caseIds, 'Replay uses the exact saved dataset');
export type EvalRunOptions = z.infer<typeof EvalRunOptions>;
export const EvalRunStart = z.object({
  options: EvalRunOptions,
  planId: z.string().regex(/^[a-f0-9]{64}$/),
  requestId: z.string().uuid(),
});
export const EvalConfiguration = z.object({
  agentId: z.string().uuid(),
  agentName: z.string(),
  agentVersion: z.number().int(),
  strategy: ReviewStrategy,
  model: EvalModel,
  modelMode: z.enum(['cheapest', 'baseline', 'saved', 'explicit']),
  allowRetry: z.boolean(),
  promptVersion: z.string(),
  fingerprint: z.string(),
  skills: z.array(z.object({ id: z.string().uuid(), name: z.string(), version: z.number().int() })),
});
export type EvalConfiguration = z.infer<typeof EvalConfiguration>;
export const EvalRunPreview = z.object({
  planId: z.string().nullable(),
  owner: EvalDatasetOwner,
  datasetVersion: z.string(),
  cases: z.number().int(),
  inputs: z.number().int(),
  configuration: EvalConfiguration.nullable(),
  plannedRequests: z.number().int().nullable(),
  maxAttempts: z.number().int().nullable(),
  estimatedCost: z.number().nullable(),
  models: z.array(EvalModel),
  savedModel: EvalModel,
  differences: z.array(z.string()),
  issue: z.string().nullable(),
});
export type EvalRunPreview = z.infer<typeof EvalRunPreview>;

export const EvalCaseOutcome = z.object({
  caseId: z.string().uuid(),
  revision: z.number().int(),
  name: z.string(),
  expectation: EvalExpectation,
  passed: z.boolean(),
  actual: z.array(Finding),
});
export type EvalCaseOutcome = z.infer<typeof EvalCaseOutcome>;
export const EvalCounters = z.object({
  matched: z.number().int(), missed: z.number().int(), forbidden: z.number().int(),
  unjudged: z.number().int(), grounded: z.number().int(), dropped: z.number().int(),
  casesPassed: z.number().int(), casesScored: z.number().int(),
});
export type EvalCounters = z.infer<typeof EvalCounters>;
export const EvalMetrics = EvalCounters.extend({
  recall: z.number().nullable(), precision: z.number().nullable(), grounding: z.number().nullable(),
});
export type EvalMetrics = z.infer<typeof EvalMetrics>;
export const EvalRunStatus = z.enum(['queued', 'running', 'completed', 'failed']);
export type EvalRunStatus = z.infer<typeof EvalRunStatus>;
export const EvalDatasetRunSummary = z.object({
  id: z.string().uuid(),
  owner: EvalDatasetOwner,
  ownerName: z.string(),
  status: EvalRunStatus,
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  datasetVersion: z.string(),
  scorerVersion: z.string(),
  configuration: EvalConfiguration,
  plannedRequests: z.number().int(),
  maxAttempts: z.number().int(),
  caseCount: z.number().int(),
  inputCount: z.number().int(),
  attempts: z.number().int(),
  unsettledAttempts: z.number().int(),
  cost: z.object({ knownUsd: z.number().nullable(), complete: z.boolean() }),
  metrics: EvalMetrics.nullable(),
  failure: z.string().nullable(),
});
export type EvalDatasetRunSummary = z.infer<typeof EvalDatasetRunSummary>;
export const EvalRunInputResult = z.object({
  inputId: z.string(),
  outcomes: z.array(EvalCaseOutcome),
  metrics: EvalMetrics,
  dropped: z.array(z.object({ finding: Finding, reason: z.string() })),
});
export type EvalRunInputResult = z.infer<typeof EvalRunInputResult>;
export const EvalDatasetRunDetail = EvalDatasetRunSummary.extend({
  systemPrompt: z.string(),
  results: z.array(EvalRunInputResult),
});
export type EvalDatasetRunDetail = z.infer<typeof EvalDatasetRunDetail>;
export const EvalRunPage = z.object({
  runs: z.array(EvalDatasetRunSummary),
  nextCursor: z.string().nullable(),
});
export type EvalRunPage = z.infer<typeof EvalRunPage>;

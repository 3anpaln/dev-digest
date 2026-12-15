import type {
  EvalCaseDetail, EvalCaseSummary, EvalConfiguration, EvalDatasetOwner,
  EvalDatasetRunSummary, EvalExpectation, EvalFindingPreview, EvalFixture, EvalMetrics, EvalModel,
  EvalRunInputResult, EvalRunOptions, EvalRunPage, EvalSource, LLMProvider, ModelInfo, StructuredRequest, UnifiedDiff,
} from '@devdigest/shared';
import type { EvaluationCase } from './scoring.js';

export const EVAL_MAX_CASES = 100;
export const EVAL_MAX_INPUTS = 20;
export const EVAL_MAX_FIXTURE_BYTES = 512 * 1024;
export const EVAL_MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;
export const EVAL_QUEUE_MS = 5 * 60_000;
export const EVAL_RUN_MS = 15 * 60_000;
export const EVAL_SCORER_VERSION = 'location-v2';
export const EVAL_ENGINE_VERSION = 'review-v2';

export interface EvalActor { workspaceId: string; userId: string }
export interface EvalAgent {
  id: string;
  name: string;
  version: number;
  model: EvalModel;
  systemPrompt: string;
  strategy: EvalConfiguration['strategy'];
  repoIntel: boolean;
  skills: (EvalConfiguration['skills'][number] & { body: string })[];
}
export interface EvalInput {
  id: string;
  fixture: EvalFixture;
  cases: EvaluationCase[];
}
export interface EvalDataset {
  owner: EvalDatasetOwner;
  ownerName: string;
  version: string;
  inputs: EvalInput[];
}
export interface EvalRequestPlan {
  requestHash: string;
  inputTokens: number;
}
export interface EvalChunkPlan extends EvalRequestPlan {
  label: string;
  repair?: EvalRequestPlan;
}
export interface EvalSnapshot {
  dataset: EvalDataset;
  configuration: EvalConfiguration;
  systemPrompt: string;
  skillBodies: string[];
  repoIntel: boolean;
  engineVersion: string;
  outputTokens: number;
  inputLimit: number;
  estimatedCost?: number | null;
  outputSchemas?: Partial<Record<'review' | 'scopedReview', Record<string, unknown>>>;
  chunks: Record<string, EvalChunkPlan[]>;
}
export interface SavedEval {
  summary: EvalDatasetRunSummary;
  snapshot: EvalSnapshot;
}
export interface RunStartRecord {
  workspaceId: string;
  requestId: string;
  planId: string;
  snapshot: EvalSnapshot;
  plannedRequests: number;
  maxAttempts: number;
}
export interface CaseValues {
  name: string;
  expectation: EvalExpectation;
  notes?: string;
}
export interface EvalCaseStore {
  requireRole(actor: EvalActor, write: boolean): Promise<void>;
  previewFinding(workspaceId: string, findingId: string): Promise<EvalFindingPreview>;
  saveFinding(workspaceId: string, findingId: string, source: EvalSource, owner: EvalDatasetOwner): Promise<EvalCaseDetail>;
  ownerName(workspaceId: string, owner: EvalDatasetOwner): Promise<string>;
  createCase(workspaceId: string, owner: EvalDatasetOwner, values: CaseValues, fixture: EvalFixture): Promise<EvalCaseDetail>;
  editCase(workspaceId: string, id: string, values: CaseValues, revision: number): Promise<EvalCaseDetail>;
  confirmCase(workspaceId: string, id: string, revision: number): Promise<EvalCaseDetail>;
  archiveCase(workspaceId: string, id: string, revision: number, archived: boolean): Promise<EvalCaseDetail>;
  caseDetail(workspaceId: string, id: string): Promise<EvalCaseDetail>;
  cases(workspaceId: string, owner: EvalDatasetOwner): Promise<EvalCaseSummary[]>;
}
export interface EvalRunStore {
  requireRole(actor: EvalActor, write: boolean): Promise<void>;
  ownerName(workspaceId: string, owner: EvalDatasetOwner): Promise<string>;
  cases(workspaceId: string, owner: EvalDatasetOwner): Promise<EvalCaseSummary[]>;
  activeCases(workspaceId: string, owner: EvalDatasetOwner): Promise<EvalCaseDetail[]>;
  hasArchivedCases(workspaceId: string, owner: EvalDatasetOwner, ids: string[]): Promise<boolean>;
  agent(workspaceId: string, id: string): Promise<EvalAgent>;
  eligibleAgents(workspaceId: string, skillId: string): Promise<{ id: string; name: string }[]>;
  run(workspaceId: string, id: string): Promise<SavedEval>;
  results(runId: string): Promise<EvalRunInputResult[]>;
  runs(workspaceId: string, owner: EvalDatasetOwner | undefined, cursor: string | undefined): Promise<EvalRunPage>;
  existing(workspaceId: string, requestId: string, agentId: string, planId: string): Promise<EvalDatasetRunSummary | undefined>;
  start(run: RunStartRecord): Promise<EvalDatasetRunSummary>;
}
export interface EvalWorkerStore {
  claim(id: string): Promise<{ snapshot: EvalSnapshot; deadline: number; maxAttempts: number; scorerVersion: string } | undefined>;
  recover(): Promise<string[]>;
  reserve(id: string): Promise<boolean>;
  releaseAttempt(id: string): Promise<void>;
  recordAttempt(id: string, costUsd: number | null): Promise<void>;
  saveResult(id: string, result: EvalRunInputResult): Promise<void>;
  finish(id: string, metrics: EvalMetrics | null, failure: string | null): Promise<void>;
}
export interface EvalModels {
  catalog(refresh?: boolean): Promise<ModelInfo[]>;
  llm(provider: EvalModel['provider']): Promise<LLMProvider>;
  estimate(model: ModelInfo, inputTokens: number, outputTokens: number): number | null;
  tokens(string: string): number;
  requestInput<T>(provider: EvalModel['provider'], request: StructuredRequest<T>): string;
  parseDiff(raw: string): UnifiedDiff;
}

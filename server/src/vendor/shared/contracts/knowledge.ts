import { z } from 'zod';

/**
 * Conformance, Onboarding, Eval, Memory, Conventions, Skills,
 * Agents and their DTOs.
 */

// ---- Conformance ----
export const ConformanceStatus = z.enum(['implemented', 'missing', 'out_of_scope']);
export type ConformanceStatus = z.infer<typeof ConformanceStatus>;

export const ConformanceItem = z.object({
  requirement: z.string(),
  status: ConformanceStatus,
  evidence_file: z.string().nullish(),
  notes: z.string().nullish(),
});
export type ConformanceItem = z.infer<typeof ConformanceItem>;

export const Conformance = z.object({
  spec_id: z.string(),
  spec_title: z.string(),
  items: z.array(ConformanceItem),
  completeness_pct: z.number().min(0).max(100),
});
export type Conformance = z.infer<typeof Conformance>;

// ---- Onboarding ----
export const OnboardingLink = z.object({
  label: z.string(),
  path: z.string(),
});
export type OnboardingLink = z.infer<typeof OnboardingLink>;

export const OnboardingSection = z.object({
  kind: z.string(),
  title: z.string(),
  body: z.string(), // markdown
  diagram: z.string().nullish(), // mermaid
  links: z.array(OnboardingLink),
});
export type OnboardingSection = z.infer<typeof OnboardingSection>;

export const Onboarding = z.object({
  sections: z.array(OnboardingSection),
});
export type Onboarding = z.infer<typeof Onboarding>;

const OnboardingRevision = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const OnboardingCount = z.number().int().nonnegative();

export const OnboardingTour = z.object({
  version: z.literal(1),
  branch: z.string().min(1),
  revision: OnboardingRevision,
  indexed_files: OnboardingCount.nullable(),
  partial: z.boolean(),
  sections: z.object({
    architecture: z.object({ overview: z.string(), diagram: z.string().nullable() }),
    critical_paths: z.array(z.object({ title: z.string(), description: z.string(), files: z.array(OnboardingLink) })),
    setup: z.array(z.object({ command: z.string(), description: z.string(), source: OnboardingLink })),
    reading_path: z.array(OnboardingLink.extend({ description: z.string() })),
    first_tasks: z.array(z.object({ title: z.string(), description: z.string(), completion: z.string().optional(), files: z.array(OnboardingLink) })),
  }),
  notices: z.object({
    architecture: z.string().optional(),
    critical_paths: z.string().optional(),
    setup: z.string().optional(),
    reading_path: z.string().optional(),
    first_tasks: z.string().optional(),
  }),
});
export type OnboardingTour = z.infer<typeof OnboardingTour>;

export const OnboardingAttempt = z.object({
  id: z.string().uuid(),
  status: z.enum(['queued', 'running', 'done', 'failed']),
  queued_at: z.string().datetime(),
  finished_at: z.string().datetime().nullable(),
});
export type OnboardingAttempt = z.infer<typeof OnboardingAttempt>;

export const OnboardingPage = z.object({
  can_generate: z.boolean(),
  readiness: z.enum(['ready', 'partial', 'disabled', 'publishing', 'failed', 'unavailable']),
  current_revision: OnboardingRevision.nullable(),
  attempt: OnboardingAttempt.nullable(),
  saved: z.discriminatedUnion('status', [
    z.object({ status: z.literal('ready'), generated_at: z.string().datetime(), tour: OnboardingTour }),
    z.object({ status: z.literal('regeneration_required'), generated_at: z.string().datetime() }),
  ]).nullable(),
});
export type OnboardingPage = z.infer<typeof OnboardingPage>;

// ---- Eval ----
export const EvalPerTrace = z.object({
  name: z.string(),
  pass: z.boolean(),
  expected: z.unknown(),
  actual: z.unknown(),
});
export type EvalPerTrace = z.infer<typeof EvalPerTrace>;

export const EvalRun = z.object({
  recall: z.number().min(0).max(1),
  precision: z.number().min(0).max(1),
  citation_accuracy: z.number().min(0).max(1),
  traces_passed: z.number().int(),
  traces_total: z.number().int(),
  duration_ms: z.number().int(),
  cost_usd: z.number().nullable(),
  per_trace: z.array(EvalPerTrace),
});
export type EvalRun = z.infer<typeof EvalRun>;

export const EvalOwnerKind = z.enum(['skill', 'agent']);
export type EvalOwnerKind = z.infer<typeof EvalOwnerKind>;

export const EvalCase = z.object({
  id: z.string(),
  owner_kind: EvalOwnerKind,
  owner_id: z.string(),
  name: z.string(),
  input_diff: z.string(),
  input_files: z.unknown(),
  input_meta: z.unknown(),
  expected_output: z.unknown(),
  notes: z.string().nullish(),
});
export type EvalCase = z.infer<typeof EvalCase>;

// ---- Memory ----
export const MemoryScope = z.enum(['repo', 'global', 'team']);
export type MemoryScope = z.infer<typeof MemoryScope>;

export const MemoryKind = z.enum([
  'decision',
  'convention',
  'preference',
  'fact',
  'learning',
]);
export type MemoryKind = z.infer<typeof MemoryKind>;

export const MemorySource = z.object({
  pr: z.number().int().nullish(),
  context: z.string(),
});
export type MemorySource = z.infer<typeof MemorySource>;

export const MemoryItem = z.object({
  content: z.string(),
  scope: MemoryScope,
  kind: MemoryKind,
  confidence: z.number().min(0).max(1),
  sources: z.array(MemorySource),
});
export type MemoryItem = z.infer<typeof MemoryItem>;

// ---- Skills ----
export const SkillType = z.enum(['rubric', 'convention', 'security', 'custom']);
export type SkillType = z.infer<typeof SkillType>;

export const SkillImportSource = z.enum(['imported_file', 'imported_url']);
export type SkillImportSource = z.infer<typeof SkillImportSource>;
export const SkillSource = z.enum(['manual', ...SkillImportSource.options, 'extracted', 'community']);
export type SkillSource = z.infer<typeof SkillSource>;
export type SkillImportDraft = { name: string; description: string; type: SkillType; body: string };
export type SkillImportPreview = {
  token: string;
  source: SkillImportSource;
  reference: string;
  draft: SkillImportDraft;
};

export const Skill = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  type: SkillType,
  source: SkillSource,
  body: z.string(),
  enabled: z.boolean(),
  version: z.number().int(),
  evidence_files: z.array(z.string()).nullish(),
});
export type Skill = z.infer<typeof Skill>;

export const EditableSkill = Skill.extend({ revision: z.string().regex(/^[a-f0-9]{64}$/) });
export type EditableSkill = z.infer<typeof EditableSkill>;
export const SkillLibraryItem = EditableSkill.extend({ assigned_agents_count: z.number().int().nonnegative() });
export type SkillLibraryItem = z.infer<typeof SkillLibraryItem>;

export const SkillVersion = z.object({
  version: z.number().int().positive(),
  body: z.string(),
  created_at: z.string(),
});
export type SkillVersion = z.infer<typeof SkillVersion>;

export const SkillStats = z.object({
  agents: z.array(z.object({ id: z.string(), name: z.string(), enabled: z.boolean() })),
  runs: z.number().int().nonnegative(),
  findings: z.number().int().nonnegative(),
  accepted: z.number().int().nonnegative(),
  dismissed: z.number().int().nonnegative(),
  categories: z.array(z.object({ name: z.string(), count: z.number().int().nonnegative() })),
});
export type SkillStats = z.infer<typeof SkillStats>;

export const CommunitySkill = z.object({
  name: z.string(),
  repo: z.string(),
  stars: z.number().int(),
  lang: z.string(),
  desc: z.string(),
});
export type CommunitySkill = z.infer<typeof CommunitySkill>;

// ---- Conventions ----
export const ConventionDecision = z.enum(['pending', 'accepted', 'rejected']);
export type ConventionDecision = z.infer<typeof ConventionDecision>;
export const ConventionEvidence = z.object({
  path: z.string(),
  start_line: z.number().int().positive(),
  end_line: z.number().int().positive(),
  snippet: z.string(),
  url: z.string(),
});
export type ConventionEvidence = z.infer<typeof ConventionEvidence>;
export const ConventionCandidate = z.object({
  id: z.string(),
  rule: z.string(),
  evidence_path: z.string(),
  evidence_snippet: z.string(),
  confidence: z.number().min(0).max(1),
  accepted: z.boolean(),
  decision: ConventionDecision,
  decided_at: z.string().datetime().nullable(),
  carried_forward: z.boolean(),
  scope: z.string(),
  evidence: z.array(ConventionEvidence).min(1),
  revision: z.string(),
});
export type ConventionCandidate = z.infer<typeof ConventionCandidate>;

export interface ConventionSkippedFile {
  path: string;
  reason: 'duplicate' | 'oversized_or_unavailable' | 'empty' | 'non_text' | 'line_too_long';
}

export interface ConventionScan {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  branch: string;
  commit: string;
  commit_url: string;
  branch_url: string;
  queued_at: string;
  finished_at: string | null;
  model_choice: { provider: Provider; model: string } | null;
  findings_count: number | null;
  files_analyzed: number | null;
  branch_files_skipped: number | null;
  focus_directory: string | null;
  file_budget_reached: boolean | null;
  file_limit: number | null;
  max_response_tokens: number | null;
  selected_files: string[] | null;
  skipped_files: ConventionSkippedFile[] | null;
  changes: { decisions_kept: number; new_findings: number; reviewed_not_rediscovered?: number; accepted_removed?: number } | null;
  error: string | null;
}

export interface ConventionsPage {
  active_branch: string | null;
  readiness: 'ready' | 'clone';
  repository: string;
  latest: ConventionScan | null;
  successful: ConventionScan | null;
  findings: ConventionCandidate[];
  attempts: ConventionScan[];
}


export interface ConventionSkillDraft {
  revision: string;
  accepted_count: number;
  workspace_name?: string;
  name: string;
  description: string;
  body: string;
}

// ---- Agents ----
// 'openrouter' routes through the OpenAI-compatible API (OpenAIProvider with a
// custom baseURL) — used by the CI runner for cheap models (DeepSeek/GLM/MiniMax).
export const Provider = z.enum(['openai', 'anthropic', 'openrouter']);
export type Provider = z.infer<typeof Provider>;

// Review execution strategy (matches @devdigest/reviewer-core's ReviewStrategy):
//  - single-pass: send the WHOLE diff in ONE model call (default)
//  - map-reduce:  one model call PER changed file (for very large diffs)
//  - auto:        single-pass, switching to map-reduce when the diff is large
export const ReviewStrategy = z.enum(['single-pass', 'map-reduce', 'auto']);
export type ReviewStrategy = z.infer<typeof ReviewStrategy>;

// CI gate policy — when a review should BLOCK (REQUEST_CHANGES + fail the check)
// vs just comment. Deterministic from finding severities, NOT the model's verdict:
//  - never:    never block, always comment (advisory only)
//  - critical: block iff >=1 CRITICAL finding (default)
//  - warning:  block iff >=1 WARNING or CRITICAL finding
//  - any:      block iff >=1 finding of any severity
export const CiFailOn = z.enum(['never', 'critical', 'warning', 'any']);
export type CiFailOn = z.infer<typeof CiFailOn>;

export const Agent = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  provider: Provider,
  model: z.string(),
  system_prompt: z.string(),
  output_schema: z.unknown().nullish(),
  enabled: z.boolean(),
  version: z.number().int(),
  strategy: ReviewStrategy.default('single-pass'),
  ci_fail_on: CiFailOn.default('critical'),
  // Inject repo-intel context (repo skeleton + callers + rank note) into this
  // agent's review prompt. Default on; gated again by the global flag.
  repo_intel: z.boolean().default(true),
});
export type Agent = z.infer<typeof Agent>;

export const AgentSkillLink = z.object({
  agent_id: z.string(),
  skill_id: z.string(),
  order: z.number().int(),
});
export type AgentSkillLink = z.infer<typeof AgentSkillLink>;

// The immutable config snapshot captured in `agent_versions` whenever an agent's
// config changes (everything but `enabled`). Mirrors the shape written by the
// agents repository — provider/model/prompt/output_schema/strategy/gate/repo_intel
// plus the ordered skill ids linked at snapshot time. Used for reproducibility
// (eval replays a past version) and for surfacing an agent's edit history.
export const AgentVersionConfig = z.object({
  provider: Provider,
  model: z.string(),
  system_prompt: z.string(),
  output_schema: z.unknown().nullish(),
  strategy: ReviewStrategy,
  ci_fail_on: CiFailOn,
  repo_intel: z.boolean(),
  skills: z.array(z.string()),
});
export type AgentVersionConfig = z.infer<typeof AgentVersionConfig>;

export const AgentVersion = z.object({
  agent_id: z.string(),
  version: z.number().int(),
  config: AgentVersionConfig,
  created_at: z.string(),
});
export type AgentVersion = z.infer<typeof AgentVersion>;

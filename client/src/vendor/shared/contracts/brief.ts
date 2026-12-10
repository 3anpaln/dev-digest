import { z } from 'zod';

/**
 * PR Brief building blocks: Intent, Blast radius, Risks, PR History,
 * Smart Diff. Composed into PrBrief.
 */

// ---- Intent ----
export const Intent = z.object({
  summary: z.string().trim().min(1).max(800),
  in_scope: z.array(z.string().trim().min(1).max(300)).max(12),
  out_of_scope: z.array(z.string().trim().min(1).max(300)).max(12),
});
export type Intent = z.infer<typeof Intent>;

// ---- Blast radius ----
export const ChangedSymbol = z.object({
  name: z.string(),
  file: z.string(),
  kind: z.string(),
});
export type ChangedSymbol = z.infer<typeof ChangedSymbol>;

export const BlastCaller = z.object({
  name: z.string(),
  file: z.string(),
  line: z.number().int(),
});
export type BlastCaller = z.infer<typeof BlastCaller>;

export const DownstreamImpact = z.object({
  symbol: z.string(),
  callers: z.array(BlastCaller),
  endpoints_affected: z.array(z.string()),
  crons_affected: z.array(z.string()),
});
export type DownstreamImpact = z.infer<typeof DownstreamImpact>;

export const BlastRadius = z.object({
  changed_symbols: z.array(ChangedSymbol),
  downstream: z.array(DownstreamImpact),
  summary: z.string(),
});
export type BlastRadius = z.infer<typeof BlastRadius>;

export const BlastRadiusResponse = BlastRadius.extend({
  downstream: z.array(DownstreamImpact.extend({ symbol_file: z.string() })),
  caller_file_facts: z.array(z.object({
    file: z.string(),
    endpoints: z.array(z.string()),
    crons: z.array(z.string()),
  })).optional(),
  counts: z.object({
    symbols: z.number().int().nonnegative(),
    callers: z.number().int().nonnegative(),
    endpoints: z.number().int().nonnegative(),
    crons: z.number().int().nonnegative(),
  }),
  index_status: z.enum(['full', 'partial', 'degraded', 'failed']),
  degraded: z.boolean(),
  reason: z.enum(['flag_off', 'index_failed', 'index_partial', 'repo_too_large', 'no_data']).nullable(),
  indexed_sha: z.string().nullable(),
  pr_files_complete: z.boolean(),
});
export type BlastRadiusResponse = z.infer<typeof BlastRadiusResponse>;

// ---- Risks ----
export const RiskSeverity = z.enum(['high', 'medium', 'low']);
export type RiskSeverity = z.infer<typeof RiskSeverity>;

export const Risk = z.object({
  kind: z.string(),
  title: z.string(),
  explanation: z.string(),
  severity: RiskSeverity,
  file_refs: z.array(z.string()),
});
export type Risk = z.infer<typeof Risk>;

export const Risks = z.object({
  risks: z.array(Risk),
});
export type Risks = z.infer<typeof Risks>;

// ---- PR History ----
export const PrHistoryItem = z.object({
  pr_number: z.number().int(),
  title: z.string(),
  merged_at: z.string(),
  author: z.string(),
  files_overlap: z.array(z.string()),
  notes: z.string(),
});
export type PrHistoryItem = z.infer<typeof PrHistoryItem>;

export const PrHistory = z.object({
  history: z.array(PrHistoryItem),
});
export type PrHistory = z.infer<typeof PrHistory>;

// ---- Smart Diff ----
export const SmartDiffRole = z.enum(['core', 'tests', 'wiring', 'docs', 'boilerplate']);
export type SmartDiffRole = z.infer<typeof SmartDiffRole>;

export const SmartDiffFile = z.object({
  path: z.string(),
  pseudocode_summary: z.string().nullish(),
  additions: z.number().int(),
  deletions: z.number().int(),
  finding_lines: z.array(z.number().int()),
});
export type SmartDiffFile = z.infer<typeof SmartDiffFile>;

export const SmartDiffGroup = z.object({
  role: SmartDiffRole,
  files: z.array(SmartDiffFile),
});
export type SmartDiffGroup = z.infer<typeof SmartDiffGroup>;

export const ProposedSplit = z.object({
  name: z.string(),
  files: z.array(z.string()),
});
export type ProposedSplit = z.infer<typeof ProposedSplit>;

export const SmartDiff = z.object({
  groups: z.array(SmartDiffGroup),
  split_suggestion: z.object({
    too_big: z.boolean(),
    total_lines: z.number().int(),
    proposed_splits: z.array(ProposedSplit),
  }),
});
export type SmartDiff = z.infer<typeof SmartDiff>;

// ---- Composed PR Brief (pr_brief.json) ----
export const BriefPath = z.string().min(1).max(4096).refine((path) =>
  !/^[a-z][a-z0-9+.-]*:|[\\\x00-\x1f\x7f]/i.test(path) &&
  path.split('/').every((segment) => segment && segment !== '.' && segment !== '..'));

export const BriefRevision = z.object({
  base_sha: z.string().min(1).nullable(),
  head_sha: z.string().min(1),
});
export type BriefRevision = z.infer<typeof BriefRevision>;

export const BriefFocus = z.object({
  file: BriefPath,
  line: z.number().int().positive(),
  reason: z.string().trim().min(1).max(500),
  side: z.enum(['LEFT', 'RIGHT']),
});
export type BriefFocus = z.infer<typeof BriefFocus>;

const BlobTarget = z.object({
  owner: z.string().regex(/^[\w-]+$/),
  repo: z.string().regex(/^(?!\.{1,2}$)[\w.-]+$/),
  revision: z.string().regex(/^(?:[a-f\d]{40}|[a-f\d]{64})$/i),
});

export const PrBrief = z.object({
  base_sha: z.string().min(1),
  head_sha: z.string().min(1),
  summary: z.string().trim().min(1).max(800),
  review_focus: z.array(BriefFocus).max(12),
  intent: Intent.nullable(),
  blast: BlastRadiusResponse.nullable(),
  risks: Risks.extend({ risks: z.array(Risk.extend({ file_refs: z.array(BriefPath).min(1) })).max(12) }),
  history: PrHistory,
  evidence: z.object({
    intent: z.enum(['available', 'partial', 'missing']),
    blast: z.enum(['available', 'partial', 'missing']),
    files: z.enum(['available', 'partial']),
    description: z.enum(['available', 'partial']),
    attachments: z.enum(['available', 'partial', 'missing']),
  }),
  risk_targets: z.array(BlobTarget.extend({ file: BriefPath })),
  attribution: z.array(z.object({
    type: z.string().min(1),
    agents: z.array(z.object({ id: z.string().uuid(), name: z.string().min(1) })),
  })),
});
export type PrBrief = z.infer<typeof PrBrief>;

export const BriefFailure = z.enum(['revision_changed', 'model_unavailable', 'input_limit', 'generation_failed']);
export type BriefFailure = z.infer<typeof BriefFailure>;
export const BriefGeneration = z.discriminatedUnion('status', [
  z.object({ status: z.literal('idle') }),
  z.object({ status: z.literal('pending') }),
  z.object({ status: z.literal('failed'), error: BriefFailure }),
]);
export const PrBriefResponse = z.object({
  revision: BriefRevision,
  brief: PrBrief.nullable(),
  generation: BriefGeneration,
});
export type PrBriefResponse = z.infer<typeof PrBriefResponse>;

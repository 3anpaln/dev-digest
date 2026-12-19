import { z } from 'zod';
import type {
  Finding,
  LLMProvider,
  ModelAttemptUsage,
  PromptAssembly,
  Review,
  RunEventKind,
  StructuredRequest,
  UnifiedDiff,
} from '@devdigest/shared';
import { Review as ReviewSchema } from '@devdigest/shared';
import { assemblePrompt, hasExplicitScope, type PromptParts } from '../prompt.js';
import { groundFindings, groundingSummary } from '../grounding.js';
import { reduceReviews, scoreFromFindings, sliceDiff } from './reduce.js';
import { structuredInputText, toJsonSchema } from '../llm/structured.js';

/**
 * reviewPullRequest — the review engine entry point.
 *
 * given (diff + resolved agent inputs + injected LLM) → grounded Review.
 *
 * This is the pure core lifted out of the server's `ReviewService.runOneAgent`:
 * assemble prompt → single-pass OR map-reduce per file → reduce → SHARED
 * citation-grounding gate. It performs NO I/O beyond the injected LLM provider
 * (no DB, GitHub, fs, memory retrieval, intent, or persistence) — those stay in
 * the caller (server persists + streams SSE; runner posts + writes an artifact).
 *
 * Skill bodies / memory / specs are RESOLVED strings here: the caller turns
 * AgentManifest skill slugs into bodies (DB in the studio, fs in the runner).
 */

/** Default map-reduce threshold (matches the server's FILE_MAP_THRESHOLD_LINES). */
export const DEFAULT_MAP_THRESHOLD_LINES = 400;
/** Default structured-output reprompt retries (matches REVIEW_MAX_RETRIES). */
export const DEFAULT_REVIEW_MAX_RETRIES = 2;
/** Reserve response capacity when enforcing Project Context input budgets. */
export const PROJECT_CONTEXT_OUTPUT_TOKENS = 4096;

const ScopedReviewSchema = ReviewSchema.extend({
  findings: z.array(ReviewSchema.shape.findings.element.extend({
    intent_scope: z.enum(['in_scope', 'out_of_scope']).nullish(),
  })),
});
type ScopedReview = z.infer<typeof ScopedReviewSchema>;

export type ReviewStrategy = 'auto' | 'single-pass' | 'map-reduce';
export type ReviewMode = 'single-pass' | 'map-reduce';

/** Progress event emitted during a review (server → SSE bus, runner → log). */
export interface ReviewEvent {
  kind: RunEventKind;
  msg: string;
  data?: unknown;
}

export interface ReviewInput {
  /** Agent system prompt (trusted). */
  systemPrompt: string;
  /** Model id understood by the injected provider (e.g. 'deepseek/deepseek-v4-flash'). */
  model: string;
  /** The PR's unified diff (already parsed; hunks carry new-side line numbers). */
  diff: UnifiedDiff;
  /** Injected LLM provider (OpenRouter in CI, OpenAI/Anthropic in the studio). */
  llm: LLMProvider;
  /** 'auto' (default) picks single-pass unless the diff is large + multi-file. */
  strategy?: ReviewStrategy;
  /** Resolved skill bodies (NOT slugs). */
  skills?: string[];
  /** Curated memory items. */
  memory?: string[];
  /** Project-context spec chunks (untrusted; delimiter-wrapped downstream). */
  specs?: string[];
  projectContext?: PromptParts['projectContext'];
  /**
   * Optional callers-of-changed-symbols digest (T1.3). Untrusted; rendered
   * before the diff section. Empty/undefined → section omitted.
   */
  callers?: string;
  /**
   * Optional repo skeleton / map (T3). Untrusted; rendered before the project
   * context section. Empty/undefined → section omitted.
   */
  repoMap?: string;
  /** PR author's description/body (untrusted; truncated + delimiter-wrapped in
      the prompt). Empty/undefined → section omitted. */
  prDescription?: string;
  intent?: PromptParts['intent'];
  /** Task framing line, e.g. "Review PR #482 …". */
  task?: string;
  /** Override the structured-output retry budget. */
  maxRetries?: number;
  /** Override provider transport retries independently of output repair. */
  transportRetries?: number;
  /** Total outbound attempts allowed per chunk, across both retry mechanisms. */
  maxAttemptsPerChunk?: number;
  /** Per-provider request timeout for bounded background runs. */
  timeoutMs?: number;
  /** Override the map-reduce line threshold. */
  mapThresholdLines?: number;
  /**
   * OpenRouter session id — forwarded on every LLM call so all chunks of this
   * review group into one session in the OpenRouter dashboard.
   */
  sessionId?: string;
  /** Progress sink. */
  onEvent?: (e: ReviewEvent) => void;
  onAttemptDispatch?: (assembly: PromptAssembly) => void;
  onAttemptUsage?: ((usage: ModelAttemptUsage) => void) | undefined;
  maxOutputTokens?: number;
  checkInputBudget?: StructuredRequest<ScopedReview>['checkInputBudget'];
  /**
   * Cancellation checkpoint, called before each (expensive) chunk LLM call.
   * Supply a function that THROWS to abort mid-run (the caller owns the error
   * type, e.g. the server's RunCancelledError); the engine stays agnostic.
   */
  checkCancelled?: () => void;
}

export interface ReviewOutcome {
  /** The reduced, GROUNDED review (findings that survived the citation gate). */
  review: Review;
  /** Human-readable grounding summary, e.g. "3/4 passed". */
  grounding: string;
  groundingCounts: { kept: number; dropped: number };
  /** Findings dropped by grounding, with reasons (for logs / "never go silent"). */
  dropped: { finding: Finding; reason: string }[];
  /** Which path ran. */
  mode: ReviewMode;
  /** Prompt assembly (for the run trace). Single-pass: the one call; map-reduce: the whole-diff assembly. */
  assembly: PromptAssembly;
  /** Per-chunk labels (for the run trace's tool_calls). */
  chunks: { label: string }[];
  tokensIn: number;
  tokensOut: number;
  costUsd: number | null;
  /** Joined raw model outputs (for the run trace). */
  raw: string;
}

function selectMode(strategy: ReviewStrategy, diff: UnifiedDiff, threshold: number): ReviewMode {
  if (strategy === 'single-pass') return 'single-pass';
  if (strategy === 'map-reduce') return diff.files.length > 1 ? 'map-reduce' : 'single-pass';
  // auto: map-reduce only when the diff is both large AND multi-file (else 1 call).
  const totalLines = diff.files.reduce((n, f) => n + f.additions + f.deletions, 0);
  return totalLines > threshold && diff.files.length > 1 ? 'map-reduce' : 'single-pass';
}

export type ReviewPlanInput = Pick<ReviewInput,
  'systemPrompt' | 'model' | 'diff' | 'strategy' | 'skills' | 'memory' | 'specs' |
  'projectContext' | 'callers' | 'repoMap' | 'prDescription' | 'intent' | 'task' | 'mapThresholdLines'
>;

/** Build the exact request messages and schema used by the review loop. */
export function planReview(input: ReviewPlanInput) {
  const threshold = input.mapThresholdLines ?? DEFAULT_MAP_THRESHOLD_LINES;
  const mode = selectMode(input.strategy ?? 'auto', input.diff, threshold);

  const promptParts = {
    system: input.systemPrompt,
    skills: input.skills,
    memory: input.memory,
    specs: input.specs,
    projectContext: input.projectContext,
    callers: input.callers,
    repoMap: input.repoMap,
    prDescription: input.prDescription,
    intent: input.intent,
    task: input.task,
  };

  // Whole-diff assembly is the trace default; overwritten below for single-pass.
  const assembly = assemblePrompt({ ...promptParts, diff: input.diff.raw }).assembly;

  const chunks =
    mode === 'map-reduce'
      ? input.diff.files.map((file) => ({ label: file.path, diffText: sliceDiff(input.diff, file) }))
      : [{ label: 'all files', diffText: input.diff.raw }];

  const filterScope = hasExplicitScope(input.intent);
  const schema = filterScope ? ScopedReviewSchema : ReviewSchema;
  return {
    assembly, mode, filterScope, schema,
    chunks: chunks.map(({ label, diffText }) => ({ label, ...assemblePrompt({ ...promptParts, diff: diffText }) })),
  };
}

export async function reviewPullRequest(input: ReviewInput): Promise<ReviewOutcome> {
  const plan = planReview(input);
  const { chunks, mode, filterScope } = plan;
  let assembly: PromptAssembly = plan.assembly;
  const maxRetries = input.maxRetries ?? DEFAULT_REVIEW_MAX_RETRIES;
  const emit = (kind: RunEventKind, msg: string, data?: unknown) =>
    input.onEvent?.({ kind, msg, data });

  emit(
    'info',
    mode === 'map-reduce'
      ? `Large diff → map-reduce over ${input.diff.files.length} files`
      : `Reviewing ${input.diff.files.length} changed file(s) in one pass`,
  );

  const partials: Review[] = [];
  const outsideScope = new Set<Finding>();
  let tokensIn = 0;
  let tokensOut = 0;
  let costUsd: number | null = 0;
  const raws: string[] = [];
  let attemptId = 0;

  function requestFor(chunk: (typeof chunks)[number]) {
    let dispatched = 0;
    const request: StructuredRequest<ScopedReview> = {
      model: input.model,
      schema: plan.schema,
      schemaName: 'Review',
      checkCancelled: input.checkCancelled,
      checkInputBudget: input.checkInputBudget,
      ...((input.onAttemptDispatch || input.maxAttemptsPerChunk !== undefined) && {
        onAttemptDispatch: () => {
          if (input.maxAttemptsPerChunk !== undefined && dispatched >= input.maxAttemptsPerChunk) {
            throw new Error('Provider attempt allowance exhausted');
          }
          input.onAttemptDispatch?.(chunk.assembly);
          dispatched++;
        },
      }),
      onAttemptUsage: input.onAttemptUsage,
      onAttemptCost: (usd) => {
        const usage = { attempt_id: String(++attemptId), cost_usd: usd };
        emit('result', 'Model attempt usage', { usage });
      },
      messages: chunk.messages,
      maxRetries,
      ...(input.transportRetries !== undefined && { transportRetries: input.transportRetries }),
      ...(input.timeoutMs !== undefined && { timeoutMs: input.timeoutMs }),
      ...(input.maxOutputTokens !== undefined && { maxTokens: input.maxOutputTokens }),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    };
    return { request, assembly: chunk.assembly };
  }

  if (input.checkInputBudget) {
    for (const chunk of chunks) {
      input.checkCancelled?.();
      const { request } = requestFor(chunk);
      if (input.llm.checkStructuredInput) {
        input.llm.checkStructuredInput(request);
      } else {
        const schema = toJsonSchema(request.schema, request.schemaName).schema;
        input.checkInputBudget(structuredInputText(request.messages, schema));
      }
    }
  }

  for (const chunk of chunks) {
    // Cancellation checkpoint — stop before the next (expensive) LLM call.
    input.checkCancelled?.();
    // 'map:' prefix only for the map-reduce path (one call per file). In
    // single-pass there is exactly one chunk (the whole diff) — don't mislabel it.
    emit(
      'tool',
      mode === 'map-reduce' ? `map: reviewing ${chunk.label}` : `Reviewing ${chunk.label} in one pass`,
      { file: chunk.label },
    );
    const planned = requestFor(chunk);
    if (mode === 'single-pass') assembly = planned.assembly;
    const res = await input.llm.completeStructured(planned.request);
    tokensIn += res.tokensIn;
    tokensOut += res.tokensOut;
    costUsd = costUsd == null || res.costUsd == null ? null : costUsd + res.costUsd;
    raws.push(res.raw);
    partials.push(res.data);
    if (filterScope) {
      for (const finding of res.data.findings) {
        if (finding.intent_scope === 'out_of_scope') outsideScope.add(finding);
      }
    }
    emit('result', `${chunk.label}: ${res.data.findings.length} candidate finding(s)`);
  }

  // Cancellation may have arrived during the final model request.
  input.checkCancelled?.();
  const merged = reduceReviews(partials);
  emit(
    'result',
    `Reduced to ${merged.findings.length} finding(s); verdict=${merged.verdict}, score=${merged.score}`,
  );

  // SHARED citation-grounding gate (the only post-step; not duplicated per strategy).
  const ground = groundFindings(merged.findings, input.diff);
  const grounding = groundingSummary(ground);
  if (ground.dropped.length) {
    emit('info', `Grounding dropped ${ground.dropped.length} ungrounded finding(s)`);
  }
  emit('result', `Citation grounding: ${grounding}`);

  // Choose the critical exception only from grounded candidates. Stable tie
  // handling keeps the first one in review order when confidence is equal.
  const outOfScope = ground.kept.filter((finding) => outsideScope.has(finding));
  const criticalSignal = outOfScope.reduce<Finding | undefined>((best, finding) =>
    finding.severity === 'CRITICAL' && (!best || finding.confidence > best.confidence) ? finding : best,
  undefined);
  const kept = ground.kept.filter((finding) => !outsideScope.has(finding) || finding === criticalSignal);
  const filtered = ground.kept.length - kept.length;
  if (outOfScope.length) {
    emit('info', `Intent scope filtered ${filtered} finding(s)${criticalSignal ? ' and retained one critical signal' : ''}`);
  }
  const review: Review = {
    ...merged,
    ...(outOfScope.length ? {
      verdict: kept.some((finding) => finding.severity === 'CRITICAL') ? 'request_changes' : kept.length ? 'comment' : 'approve',
      ...(filtered ? { summary: `${kept.length} finding(s) after applying PR intent scope.` } : {}),
    } : {}),
    findings: kept,
    score: scoreFromFindings(kept),
  };

  // Score is derived from the findings that SURVIVED grounding (not the model's
  // self-reported number, and not the pre-grounding set) so the score, the
  // findings list, and the deterministic event always agree.
  return {
    review,
    grounding,
    groundingCounts: { kept: ground.kept.length, dropped: ground.dropped.length },
    dropped: ground.dropped,
    mode,
    assembly,
    chunks: chunks.map((c) => ({ label: c.label })),
    tokensIn,
    tokensOut,
    costUsd,
    raw: raws.join('\n---\n'),
  };
}

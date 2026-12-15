import type { LLMProvider, ModelAttemptUsage, StructuredRequest, StructuredResult } from '@devdigest/shared';
import { reviewPullRequest } from '@devdigest/reviewer-core';
import { withTimeout } from '../../platform/resilience.js';
import { validateEvalFixture } from './cases.js';
import { evalHash, evalRepairRequest, evalReviewInput } from './run-plan.js';
import { aggregateEvalMetrics, scoreEvalInput } from './scoring.js';
import { EVAL_ENGINE_VERSION, EVAL_SCORER_VERSION, type EvalChunkPlan, type EvalModels, type EvalRequestPlan, type EvalWorkerStore } from './ports.js';

type ManagedJob = (id: string, task: () => Promise<void>) => Promise<void>;
class ChangedEvalRequest extends Error {}

function retryable(error: unknown, usage: ModelAttemptUsage | undefined) {
  if (usage?.outcome === 'invalid_output' || usage?.outcome === 'transport_error') return true;
  if (usage?.outcome !== 'provider_error') return false;
  const status = (error as { status?: number } | undefined)?.status;
  return status === undefined || status === 408 || status === 409 || status === 429 || status >= 500;
}

export class EvalWorker {
  private readonly scheduled = new Set<string>();

  constructor(
    private readonly store: EvalWorkerStore,
    private readonly models: EvalModels,
    private readonly enqueue: ManagedJob,
    private readonly report: (id: string) => void,
  ) {}

  schedule = (id: string) => {
    if (this.scheduled.has(id)) return;
    this.scheduled.add(id);
    void this.enqueue(id, () => this.run(id)).catch(() => this.report(id))
      .finally(() => this.scheduled.delete(id));
  };

  async recover() {
    for (const id of await this.store.recover()) this.schedule(id);
  }

  private boundedProvider(
    id: string, provider: LLMProvider, chunks: EvalChunkPlan[], checkDeadline: () => void, deadline: number,
  ): LLMProvider {
    let next = 0;
    return {
      id: provider.id,
      listModels: () => provider.listModels(),
      embed: (texts) => provider.embed(texts),
      complete: async () => { throw new Error('Eval runs require a planned structured request'); },
      completeStructured: async <T>(request: StructuredRequest<T>) => {
        const approved = chunks[next++];
        if (!approved) throw new ChangedEvalRequest();
        const first = await this.attempt(id, provider, request, approved, checkDeadline, deadline);
        if ('result' in first) return first.result;
        if (!approved.repair || !retryable(first.error, first.usage)) throw first.error;
        const repair = first.usage?.outcome === 'invalid_output';
        const second = await this.attempt(
          id, provider, repair ? evalRepairRequest(request) : request, repair ? approved.repair : approved,
          checkDeadline, deadline,
        );
        if ('result' in second) return second.result;
        throw second.error;
      },
    };
  }

  private async attempt<T>(
    id: string, provider: LLMProvider, request: StructuredRequest<T>, approved: EvalRequestPlan,
    checkDeadline: () => void, deadline: number,
  ): Promise<{ result: StructuredResult<T> } | { error: unknown; usage: ModelAttemptUsage | undefined }> {
    const checkInputBudget = (input: string) => {
      if (approved.requestHash !== evalHash(input) || approved.inputTokens !== this.models.tokens(input)) {
        throw new ChangedEvalRequest();
      }
    };
    checkDeadline();
    checkInputBudget(this.models.requestInput(provider.id, request));
    if (!await this.store.reserve(id)) throw new Error('Eval attempt allowance exhausted');
    let open = true;
    let dispatched = false;
    let usage: ModelAttemptUsage | undefined;
    try {
      checkDeadline();
      const timeoutMs = Math.max(1, Math.min(90_000, deadline - Date.now()));
      const result = await withTimeout(provider.completeStructured({
        ...request,
        // Each adapter invocation represents exactly one attempt. Eval owns the
        // optional second attempt so its first charge is durable before retry.
        maxRetries: 0,
        transportRetries: 0,
        timeoutMs,
        checkInputBudget,
        onAttemptDispatch: () => {
          if (!open || dispatched) throw new Error('Eval attempt allowance exhausted');
          checkDeadline();
          request.onAttemptDispatch?.();
          dispatched = true;
        },
        onAttemptUsage: (event) => {
          if (open && dispatched && !usage) usage = event;
        },
      }), timeoutMs);
      if (!dispatched) throw new Error('Provider completed without an authorized attempt');
      return { result } as const;
    } catch (error) {
      return { error, usage } as const;
    } finally {
      open = false;
      if (dispatched) {
        const cost = usage?.costUsd;
        await this.store.recordAttempt(id, typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null);
      } else {
        await this.store.releaseAttempt(id);
      }
    }
  }

  private async run(id: string) {
    const claim = await this.store.claim(id);
    if (!claim) return;
    const { snapshot, deadline } = claim;
    const config = snapshot.configuration;
    let failedInput: string[] = [];
    const metrics = [];
    const checkDeadline = () => {
      if (Date.now() >= deadline) throw new Error('Eval run expired');
    };
    try {
      const planned = Object.values(snapshot.chunks).flat();
      const allowed = config.allowRetry ? 2 : 1;
      if (snapshot.engineVersion !== EVAL_ENGINE_VERSION || claim.scorerVersion !== EVAL_SCORER_VERSION ||
          planned.length * allowed !== claim.maxAttempts ||
          planned.some(({ repair }) => Boolean(repair) !== config.allowRetry)) throw new ChangedEvalRequest();
      const provider = await this.models.llm(config.model.provider);
      if (provider.id !== config.model.provider) throw new ChangedEvalRequest();
      for (const input of snapshot.dataset.inputs) {
        failedInput = input.cases.map(({ name }) => name);
        checkDeadline();
        const diff = validateEvalFixture(input.fixture, this.models.parseDiff);
        const chunks = snapshot.chunks[input.id] ?? [];
        const review = await reviewPullRequest({
          ...evalReviewInput(input.fixture, diff, { ...snapshot, strategy: config.strategy }, config.model.model),
          llm: this.boundedProvider(id, provider, chunks, checkDeadline, deadline),
          checkCancelled: checkDeadline,
          maxOutputTokens: snapshot.outputTokens,
          maxAttemptsPerChunk: allowed,
        });
        if (review.chunks.length !== chunks.length) throw new ChangedEvalRequest();
        const score = scoreEvalInput(input.cases, review.review.findings, review.groundingCounts.kept, review.groundingCounts.dropped);
        await this.store.saveResult(id, { ...score, inputId: input.id, dropped: review.dropped });
        metrics.push(score.metrics);
      }
      await this.store.finish(id, aggregateEvalMetrics(metrics), null);
    } catch (error) {
      const reason = Date.now() >= deadline ? 'The evaluation reached its run deadline.'
        : error instanceof ChangedEvalRequest ? 'The approved provider request changed. Preview and confirm a new run.'
          : failedInput.length ? 'A frozen input could not be reviewed.' : 'The selected reviewer or execution plan is unavailable.';
      const affected = failedInput.length ? ' Affected cases: ' + failedInput.slice(0, 3).join(', ')
        + (failedInput.length > 3 ? ' and others.' : '.') : '';
      await this.store.finish(id, null, reason + affected);
    }
  }
}

import { randomUUID } from 'node:crypto';
import { planReview, reviewPullRequest } from '@devdigest/reviewer-core';
import type { L06Experiment, L06Settings, L06Start, LLMProvider, ModelAttemptUsage } from '@devdigest/shared';
import { AppError, ValidationError } from '../../platform/errors.js';
import { TimeoutError, withTimeout } from '../../platform/resilience.js';
import { L06_SENSITIVITY_CASES, L06_SENSITIVITY_FIXTURE, L06_SENSITIVITY_PROMPTS } from './l06-fixture.js';
import { EVAL_SCORER_VERSION, type EvalActor, type EvalModels } from './ports.js';
import { evalHash, evalReviewInput } from './run-plan.js';
import { scoreEvalInput } from './scoring.js';

export interface L06Store {
  role(actor: EvalActor): Promise<'owner' | 'member' | 'viewer' | undefined>;
  settings(workspaceId: string): Promise<L06Settings | undefined>;
  saveSettings(workspaceId: string, settings: L06Settings): Promise<void>;
  latest(workspaceId: string): Promise<L06Experiment | null>;
  find(workspaceId: string, requestId: string): Promise<L06Experiment | undefined>;
  create(workspaceId: string, requestId: string, experiment: L06Experiment, deadline: Date): Promise<L06Experiment>;
  claim(id: string): Promise<{ experiment: L06Experiment; deadline: number; revision: number } | undefined>;
  save(experiment: L06Experiment, revision: number): Promise<number | undefined>;
  recover(now: Date): Promise<{ id: string }[]>;
}

const defaults: L06Settings = { model: null, maxCostUsd: 1, maxRequests: 10 };
const datasetVersion = evalHash({ fixture: L06_SENSITIVITY_FIXTURE, cases: L06_SENSITIVITY_CASES });
const nano = 1_000_000_000;
const maxOutputTokens = 8192;
const attemptTimeoutMs = 60_000;
class Stopped extends Error {}
class LostClaim extends Error {}

function stopReason(run: L06Experiment, costNano: number, requests: number) {
  const counted = run.attempts.filter((attempt) => attempt.state !== 'released');
  if (counted.length + requests > run.settings.maxRequests) return 'The request limit would be exceeded.';
  // Keep the full conservative bound even after settlement. Reports show observed cost separately.
  const committed = counted.reduce((total, { boundUsd }) => total + Math.round(boundUsd * nano), 0);
  if (committed + costNano > Math.round(run.settings.maxCostUsd * nano)) return 'The spend limit would be exceeded.';
  return null;
}

export class L06Experiments {
  constructor(
    private readonly store: L06Store,
    private readonly models: EvalModels,
    private readonly enqueue: (id: string, task: () => Promise<void>) => Promise<void>,
    private readonly report: (id: string) => void,
  ) {}

  private async access(actor: EvalActor, write = false) {
    const role = await this.store.role(actor);
    if (!role || (write && role === 'viewer')) {
      throw new AppError('forbidden', 'Your workspace role does not allow this action.', 403);
    }
    return role !== 'viewer';
  }

  async settings(actor: EvalActor) {
    const canEdit = await this.access(actor);
    return { settings: await this.store.settings(actor.workspaceId) ?? defaults, canEdit };
  }

  async saveSettings(actor: EvalActor, settings: L06Settings) {
    await this.access(actor, true);
    if (settings.model && !(await this.models.catalog()).some((model) =>
      model.provider === settings.model?.provider && model.id === settings.model.model && model.structuredOutput !== false)) {
      throw new ValidationError('Choose an available provider model that supports structured output.');
    }
    await this.store.saveSettings(actor.workspaceId, settings);
    return { settings, canEdit: true };
  }

  async latest(actor: EvalActor) {
    await this.access(actor);
    return { experiment: await this.store.latest(actor.workspaceId) };
  }

  async start(actor: EvalActor, input: L06Start) {
    await this.access(actor, true);
    const found = await this.store.find(actor.workspaceId, input.requestId);
    const settings = found?.settings ?? await this.store.settings(actor.workspaceId);
    if (!settings?.model) throw new ValidationError('Choose a provider and model in Live Sensitivity Settings first.');
    const now = Date.now();
    const experiment = found ?? await this.store.create(actor.workspaceId, input.requestId, {
      id: randomUUID(), status: 'queued', reason: null, settings: { ...settings, model: settings.model },
      createdAt: new Date(now).toISOString(), completedAt: null, requestedSets: input.sets,
      datasetVersion, scorerVersion: EVAL_SCORER_VERSION, attempts: [], results: [],
    }, new Date(now + 20 * 60_000));
    if (experiment.requestedSets !== input.sets) throw new AppError('conflict', 'This experiment request ID was already used.', 409);
    if (experiment.status === 'queued') this.schedule(experiment.id);
    return { experiment };
  }

  private schedule(id: string) {
    void this.enqueue(id, () => this.run(id)).catch(() => this.report(id));
  }

  async recover() {
    for (const { id } of await this.store.recover(new Date())) this.schedule(id);
  }

  private async run(id: string) {
    const claim = await this.store.claim(id);
    if (!claim) return;
    const run = claim.experiment;
    let revision = claim.revision;
    const save = async () => {
      const next = await this.store.save(run, revision);
      if (next === undefined) throw new LostClaim();
      revision = next;
    };
    const checkDeadline = () => {
      if (Date.now() >= claim.deadline) throw new Stopped('The experiment reached its deadline.');
    };
    try {
      if (run.datasetVersion !== datasetVersion || run.scorerVersion !== EVAL_SCORER_VERSION) {
        throw new Stopped('The queued experiment fixture or scorer version is unavailable.');
      }
      const { provider: providerId, model } = run.settings.model;
      const catalog = await this.models.catalog(true);
      const selected = catalog.find((entry) => entry.provider === providerId && entry.id === model && entry.structuredOutput !== false);
      if (!selected) throw new Stopped('The pinned provider model is unavailable for structured review.');
      const provider = await this.models.llm(providerId);
      if (provider.id !== providerId) throw new Stopped('The pinned provider is unavailable.');

      const diff = this.models.parseDiff(L06_SENSITIVITY_FIXTURE.rawDiff);
      const outputTokens = Math.min(maxOutputTokens, selected.maxOutputTokens ?? maxOutputTokens);
      const inputLimit = Math.min(selected.inputLimit ?? Infinity, (selected.contextLength ?? Infinity) - outputTokens);
      const conditions = L06_SENSITIVITY_PROMPTS.map(({ id, systemPrompt }) => {
        const input = evalReviewInput(L06_SENSITIVITY_FIXTURE, diff, {
          systemPrompt, strategy: 'single-pass', repoIntel: false, skillBodies: [],
        }, model);
        const plan = planReview(input);
        if (plan.chunks.length !== 1) throw new Stopped('The live fixture no longer fits a single review request.');
        const request = { model, schemaName: 'Review', schema: plan.schema, messages: plan.chunks[0]!.messages };
        const serialized = this.models.requestInput(providerId, request);
        const tokens = this.models.tokens(serialized);
        if (!Number.isFinite(inputLimit) || tokens > inputLimit) throw new Stopped('The pinned model has no adequate input limit.');
        const quote = providerId === 'openrouter' && !selected.pricing ? null : this.models.estimate(selected, tokens, outputTokens);
        if (quote === null || !Number.isSafeInteger(Math.ceil(quote * nano)) || quote < 0) {
          throw new Stopped('The price of a planned provider request could not be bounded.');
        }
        return { id, input, serialized, costNano: Math.ceil(quote * nano) };
      });

      for (let set = 1; set <= run.requestedSets; set++) {
        if (set > 1) {
          const reason = stopReason(run, conditions.reduce((total, condition) => total + condition.costNano, 0), conditions.length);
          if (reason) throw new Stopped(`A complete repeat does not fit. ${reason}`);
        }
        for (const condition of conditions) {
          checkDeadline();
          const reason = stopReason(run, condition.costNano, 1);
          if (reason) throw new Stopped(reason);
          const attempt: L06Experiment['attempts'][number] = {
            set, condition: condition.id, state: 'reserved', boundUsd: condition.costNano / nano, costUsd: null, dispatched: null,
          };
          run.attempts.push(attempt);
          await save();

          let open = true;
          let dispatched = false;
          let usage: ModelAttemptUsage | undefined;
          const timeoutMs = Math.max(1, Math.min(attemptTimeoutMs, claim.deadline - Date.now()));
          const check = () => {
            checkDeadline();
            if (!open) throw new Stopped('The provider attempt expired.');
          };
          const llm: LLMProvider = {
            id: providerId, listModels: () => provider.listModels(),
            complete: async () => { throw new Stopped('The experiment allows only a planned structured request.'); },
            embed: async () => { throw new Stopped('The experiment does not use embeddings.'); },
            completeStructured: (request) => {
              check();
              if (request.model !== model || request.maxTokens !== outputTokens ||
                  this.models.requestInput(providerId, request) !== condition.serialized) {
                throw new Stopped('The approved provider input changed.');
              }
              return withTimeout(provider.completeStructured({
                ...request,
                rejectTruncated: true,
                checkInputBudget: (input) => {
                  if (input !== condition.serialized) throw new Stopped('The approved provider input changed.');
                },
              }), timeoutMs);
            },
          };
          try {
            const review = await reviewPullRequest({
              ...condition.input, llm, checkCancelled: check, maxRetries: 0, transportRetries: 0,
              maxOutputTokens: outputTokens, timeoutMs, maxAttemptsPerChunk: 1,
              onAttemptDispatch: () => {
                check();
                if (dispatched) throw new Stopped('The provider attempted a duplicate dispatch.');
                dispatched = true;
              },
              onAttemptUsage: (event) => { if (open && dispatched && !usage) usage = event; },
            });
            if (!dispatched) throw new Stopped('The provider returned without an authorized dispatch.');
            const grounding = review.groundingCounts;
            const score = scoreEvalInput(L06_SENSITIVITY_CASES, review.review.findings, grounding.kept, grounding.dropped);
            run.results.push({ set, condition: condition.id, promptVersion: evalHash(condition.input.systemPrompt), ...score });
          } catch (error) {
            if (usage?.outcome === 'output_limit') throw new Stopped('The provider reached the pinned output token limit.');
            if (usage?.outcome === 'invalid_output') throw new Stopped('The provider returned an invalid structured review.');
            if (error instanceof TimeoutError) throw new Stopped('The live provider request timed out.');
            throw error;
          } finally {
            open = false;
            const cost = usage?.costUsd;
            const known = typeof cost === 'number' && Number.isFinite(cost) && cost >= 0;
            Object.assign(attempt, {
              state: dispatched ? known ? 'charged' : 'uncertain' : 'released',
              dispatched, costUsd: known ? cost : null, costSource: usage?.costSource,
              tokensIn: usage?.tokensIn, tokensOut: usage?.tokensOut, outcome: usage?.outcome,
            });
            await save();
          }
          if (attempt.costUsd !== null && Math.ceil(attempt.costUsd * nano) > condition.costNano) {
            throw new Stopped('The provider reported a cost above its reservation.');
          }
        }
      }
      const passed = (condition: typeof conditions[number]['id']) => run.results
        .filter((result) => result.condition === condition).reduce((total, result) => total + result.metrics.casesPassed, 0);
      const modified = passed('modified');
      run.status = modified > passed('baseline') && modified > passed('poor') ? 'completed' : 'inconclusive';
      if (run.status === 'inconclusive') run.reason = 'The modified prompt did not exceed both comparators on cases passed.';
    } catch (error) {
      if (error instanceof LostClaim) return;
      run.status = 'stopped';
      run.reason = error instanceof Stopped ? error.message : 'A live provider request or experiment step failed.';
    }
    run.completedAt = new Date().toISOString();
    await save();
  }
}

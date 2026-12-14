import { createHash } from 'node:crypto';
import {
  planReview, PROJECT_CONTEXT_OUTPUT_TOKENS, toJsonSchema, wrapUntrusted, type ReviewPlanInput,
} from '@devdigest/reviewer-core';
import type {
  EvalCaseDetail, EvalConfiguration, EvalDatasetOwner, EvalFixture, EvalModel, EvalRunOptions, ModelInfo, StructuredRequest, UnifiedDiff,
} from '@devdigest/shared';
import { ValidationError } from '../../platform/errors.js';
import { validateEvalFixture } from './cases.js';
import { hasConflictingExpectations } from './scoring.js';
import {
  EVAL_ENGINE_VERSION, EVAL_MAX_CASES, EVAL_MAX_INPUTS, EVAL_MAX_SNAPSHOT_BYTES,
  EVAL_SCORER_VERSION, type EvalAgent, type EvalChunkPlan, type EvalDataset, type EvalInput, type EvalModels, type EvalSnapshot,
} from './ports.js';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

export function evalHash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

function fixtureInput(fixture: EvalFixture) {
  return {
    rawDiff: fixture.rawDiff, description: fixture.metadata.description, context: fixture.context,
    title: fixture.context.task ? undefined : fixture.metadata.title,
  };
}

export function buildEvalDataset(owner: EvalDatasetOwner, ownerName: string, cases: EvalCaseDetail[]): EvalDataset {
  if (!cases.length) throw new ValidationError('Add or confirm at least one eval case.');
  if (cases.length > EVAL_MAX_CASES) throw new ValidationError('A run can include at most 100 eval cases.');
  const groups = new Map<string, EvalInput>();
  const identities = [];
  for (const item of [...cases].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!item.fixture || !item.expectation) throw new ValidationError('An active case lacks verified replay evidence.');
    const id = evalHash(fixtureInput(item.fixture));
    const group = groups.get(id) ?? { id, fixture: item.fixture, cases: [] };
    group.cases.push({ id: item.id, name: item.name, revision: item.revision, expectation: item.expectation });
    groups.set(id, group);
    identities.push({ id: item.id, revision: item.revision, expectation: item.expectation, input: id });
  }
  if (groups.size > EVAL_MAX_INPUTS) throw new ValidationError('A run can include at most 20 distinct frozen inputs.');
  const inputs = [...groups.values()];
  if (inputs.some((input) => hasConflictingExpectations(input.cases))) {
    throw new ValidationError('The dataset has conflicting positive and negative expectations for the same input.');
  }
  return { owner, ownerName, version: evalHash({ owner, identities }), inputs };
}

export function evalReviewInput(
  fixture: EvalFixture, diff: UnifiedDiff,
  agent: { systemPrompt: string; strategy: EvalConfiguration['strategy']; repoIntel: boolean; skillBodies: string[] },
  model: string,
): ReviewPlanInput {
  return {
    model, diff, systemPrompt: agent.systemPrompt, strategy: agent.strategy, skills: agent.skillBodies,
    prDescription: fixture.metadata.description, task: fixture.context.task ??
      (fixture.metadata.title ? wrapUntrusted('pr-title', fixture.metadata.title) : undefined),
    intent: fixture.context.intent, projectContext: fixture.context.projectContext,
    ...(agent.repoIntel && { callers: fixture.context.callers, repoMap: fixture.context.repoMap }),
  };
}

function sameModel(a?: EvalModel, b?: EvalModel) {
  return Boolean(a && b && a.provider === b.provider && a.model === b.model);
}

function limits(model: ModelInfo, largestInput: number) {
  const output = Math.min(PROJECT_CONTEXT_OUTPUT_TOKENS, model.maxOutputTokens ?? Infinity);
  const input = Math.min(model.inputLimit ?? Infinity, model.contextLength ? model.contextLength - output : Infinity);
  if (model.structuredOutput === false || !Number.isFinite(input) || input < largestInput) return null;
  return { output, input };
}

function modelChoice(info: ModelInfo): EvalModel {
  return { provider: info.provider, model: info.id };
}

export function evalRepairRequest<T>(request: StructuredRequest<T>): StructuredRequest<T> {
  return {
    ...request,
    // Use a constant correction so prior provider output cannot expand the approved request.
    messages: [
      ...request.messages,
      { role: 'user', content: 'The previous response did not match the schema. Return only a valid result matching the required schema.' },
    ],
  };
}

function differences(previous: EvalSnapshot | undefined, current: EvalSnapshot) {
  if (!previous) return [];
  const a = previous.configuration;
  const b = current.configuration;
  const changes: string[] = [];
  if (a.agentId !== b.agentId) changes.push('Reviewer agent');
  if (a.agentVersion !== b.agentVersion) changes.push('Agent configuration version');
  if (!sameModel(a.model, b.model)) changes.push('Provider or model');
  if (a.promptVersion !== b.promptVersion) changes.push('System prompt');
  if (evalHash(a.skills) !== evalHash(b.skills) || evalHash(previous.skillBodies) !== evalHash(current.skillBodies)) changes.push('Attached skills');
  if (a.allowRetry !== b.allowRetry) changes.push('Retry policy');
  if (a.strategy !== b.strategy) changes.push('Review strategy');
  if (previous.repoIntel !== current.repoIntel) changes.push('Repository context');
  if (previous.engineVersion !== current.engineVersion) changes.push('Review engine');
  if (previous.inputLimit !== current.inputLimit || previous.outputTokens !== current.outputTokens) {
    changes.push('Model token limits');
  }
  if (evalHash(previous.outputSchemas ?? {}) !== evalHash(current.outputSchemas ?? {})) changes.push('Output schema');
  if (evalHash(previous.chunks) !== evalHash(current.chunks)) changes.push('Provider request plan');
  if (previous.estimatedCost !== current.estimatedCost) changes.push('Estimated cost');
  return changes;
}

export function previewEvalRun(
  dataset: EvalDataset,
  agent: EvalAgent,
  catalog: readonly ModelInfo[],
  models: EvalModels,
  options: EvalRunOptions,
  baseline?: EvalSnapshot,
) {
  const skillBodies = agent.skills.map(({ body }) => body);
  const outputSchemas: NonNullable<EvalSnapshot['outputSchemas']> = {};
  const plans = dataset.inputs.map((input) => {
    if (input.fixture.metadata.prId && !input.fixture.metadata.revisionSource) {
      throw new ValidationError('A frozen input lacks a verified PR revision. Review the current revision and create a new case.');
    }
    const plan = planReview(evalReviewInput(input.fixture, validateEvalFixture(input.fixture, models.parseDiff), {
      ...agent, skillBodies,
    }, agent.model.model));
    outputSchemas[plan.filterScope ? 'scopedReview' : 'review'] ??= toJsonSchema(plan.schema, 'Review').schema;
    return { id: input.id, schema: plan.schema, chunks: plan.chunks };
  });
  const plannedRequests = plans.reduce((sum, plan) => sum + plan.chunks.length, 0);
  const maxAttempts = plannedRequests * (options.allowRetry ? 2 : 1);
  const plansByProvider = new Map<EvalModel['provider'], {
    chunks: EvalSnapshot['chunks']; inputTotal: number; largest: number;
  }>();
  const eligible = catalog.flatMap((model) => {
    let budget = plansByProvider.get(model.provider);
    if (!budget) {
      const chunks = Object.fromEntries(plans.map(({ id, schema, chunks }) => [
        id,
        chunks.map(({ label, messages }): EvalChunkPlan => {
          const request: StructuredRequest<unknown> = { model: model.id, schema, schemaName: 'Review', messages };
          const forecast = (req: StructuredRequest<unknown>) => {
            const input = models.requestInput(model.provider, req);
            return { requestHash: evalHash(input), inputTokens: models.tokens(input) };
          };
          return { label, ...forecast(request), ...(options.allowRetry && { repair: forecast(evalRepairRequest(request)) }) };
        }),
      ]));
      let inputTotal = 0;
      let largest = 0;
      for (const { inputTokens, repair } of Object.values(chunks).flat()) {
        const attemptLimit = Math.max(inputTokens, repair?.inputTokens ?? 0);
        inputTotal += inputTokens + (repair ? attemptLimit : 0);
        largest = Math.max(largest, attemptLimit);
      }
      budget = { chunks, inputTotal, largest };
      plansByProvider.set(model.provider, budget);
    }
    const bound = limits(model, budget.largest);
    if (!bound) return [];
    const cost = models.estimate(model, budget.inputTotal, bound.output * maxAttempts);
    return [{ model: modelChoice(model), bound, cost, chunks: budget.chunks }];
  }).sort((a, b) => (a.cost ?? Infinity) - (b.cost ?? Infinity)
    || a.model.provider.localeCompare(b.model.provider) || a.model.model.localeCompare(b.model.model));

  const baselineModel = baseline?.configuration.model;
  const modelMode = options.model ? 'explicit' : options.useSavedModel ? 'saved' : baseline ? 'baseline' : 'cheapest';
  const intended = options.model ?? (options.useSavedModel ? agent.model : baselineModel);
  const selected = intended ? eligible.find((item) => sameModel(item.model, intended))
    : eligible.find((item) => item.cost !== null);
  const base = {
    owner: dataset.owner, datasetVersion: dataset.version, cases: dataset.inputs.reduce((sum, input) => sum + input.cases.length, 0),
    inputs: dataset.inputs.length, models: eligible.map(({ model }) => model), savedModel: agent.model,
    plannedRequests, maxAttempts,
  };
  if (!selected) return {
    preview: { ...base, planId: null, estimatedCost: null, configuration: null, differences: [],
      issue: intended ? 'The selected model is unavailable or does not fit these inputs. Choose another eligible model.'
        : 'No eligible model has known pricing. Choose an eligible model to proceed.' },
    snapshot: null,
  };

  const configuration = {
    agentId: agent.id, agentName: agent.name, agentVersion: agent.version, strategy: agent.strategy,
    model: selected.model, modelMode, allowRetry: options.allowRetry, promptVersion: evalHash(agent.systemPrompt),
    skills: agent.skills.map(({ body: _body, ...skill }) => skill),
  } satisfies Omit<EvalConfiguration, 'fingerprint'>;
  const bounds = {
    outputTokens: selected.bound.output, inputLimit: selected.bound.input, chunks: selected.chunks,
    estimatedCost: selected.cost, outputSchemas,
  };
  const snapshot: EvalSnapshot = {
    dataset, configuration: {
      ...configuration, fingerprint: evalHash({
        ...configuration, modelMode: undefined, skillBodies, repoIntel: agent.repoIntel, ...bounds,
      }),
    },
    systemPrompt: agent.systemPrompt, skillBodies, repoIntel: agent.repoIntel, engineVersion: EVAL_ENGINE_VERSION,
    ...bounds,
  };
  if (Buffer.byteLength(JSON.stringify(snapshot)) > EVAL_MAX_SNAPSHOT_BYTES) {
    throw new ValidationError('The full eval snapshot exceeds 4 MiB.');
  }
  const planId = evalHash({ snapshot, scorer: EVAL_SCORER_VERSION });
  return {
    preview: { ...base, planId, configuration: snapshot.configuration,
      estimatedCost: selected.cost, differences: differences(baseline, snapshot), issue: null },
    snapshot,
  };
}

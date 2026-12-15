import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonSchemaInputText } from '@devdigest/reviewer-core';
import { EvalCaseDetail, EvalRunInputResult, type EvalRunOptions, type LLMProvider, type ModelInfo, type StructuredRequest } from '@devdigest/shared';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import { validateEvalFixture } from '../src/modules/evals/cases.js';
import { L06_SENSITIVITY_CASES, L06_SENSITIVITY_FIXTURE, L06_SENSITIVITY_PROMPTS } from '../src/modules/evals/l06-fixture.js';
import { EVAL_SCORER_VERSION, type EvalAgent, type EvalModels, type EvalRunStore, type EvalWorkerStore, type RunStartRecord } from '../src/modules/evals/ports.js';
import { EvalRuns } from '../src/modules/evals/runs.js';
import { aggregateEvalMetrics, scoreEvalInput, type EvaluationCase } from '../src/modules/evals/scoring.js';
import { EvalWorker } from '../src/modules/evals/worker.js';
import { L06_SCORING_CASES, L06_SCRIPTED_FINDINGS } from './fixtures/l06-eval.js';

const owner = { kind: 'agent', id: '00000000-0000-4000-8000-000000000001' } as const;
const skill = { id: '00000000-0000-4000-8000-000000000002', name: 'Review rules', version: 1, body: 'Keep each finding specific.' };
const model: ModelInfo = { id: 'l06-scripted-reviewer', provider: 'openai', contextLength: 65_536, structuredOutput: true };
const actor = { workspaceId: 'offline-workspace', userId: 'offline-user' };
const options: EvalRunOptions = { useSavedModel: true, allowRetry: false };

const rejectOutbound = vi.fn(async () => { throw new Error('L06 cannot use outbound services'); });
beforeEach(() => {
  rejectOutbound.mockClear();
  vi.stubGlobal('fetch', rejectOutbound);
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(rejectOutbound).not.toHaveBeenCalled();
});

function sourceCase(label: EvaluationCase, fixture = L06_SENSITIVITY_FIXTURE): EvalCaseDetail {
  return EvalCaseDetail.parse({ ...label, owner, fixture, state: 'active', source: null, notes: null, latest: null });
}

function scriptedProvider(beforeResponse?: (request: StructuredRequest<unknown>) => Promise<void>) {
  const requests: StructuredRequest<unknown>[] = [];
  const provider: LLMProvider = {
    id: model.provider,
    listModels: rejectOutbound,
    complete: rejectOutbound,
    embed: rejectOutbound,
    async completeStructured<T>(request: StructuredRequest<T>) {
      const system = request.messages.find(({ role }) => role === 'system')?.content;
      const condition = L06_SENSITIVITY_PROMPTS.find(({ systemPrompt }) => system?.startsWith(`${systemPrompt}\n\n`));
      if (!condition) throw new Error('Expected a known prompt in the assembled system message');
      request.onAttemptDispatch?.();
      requests.push(request);
      await beforeResponse?.(request);
      const payload = { verdict: 'comment', summary: 'Scripted evaluation.', score: 100, findings: L06_SCRIPTED_FINDINGS[condition.id] };
      const data = request.schema.parse(payload);
      request.onAttemptUsage?.({ outcome: 'succeeded', costUsd: 0, costSource: 'estimate' });
      return { data, model: request.model, tokensIn: 0, tokensOut: 0, costUsd: 0, raw: JSON.stringify(payload), attempts: 1 };
    },
  };
  return { provider, requests };
}

function offlineRun(provider: LLMProvider, systemPrompt: string, cases: EvalCaseDetail[]) {
  const runId = '00000000-0000-4000-8000-000000000003';
  const agent: EvalAgent = {
    id: owner.id, name: 'L06 reviewer', version: 1, systemPrompt, strategy: 'single-pass',
    repoIntel: false, model: { provider: model.provider, model: model.id }, skills: [structuredClone(skill)],
  };
  const models: EvalModels = {
    llm: vi.fn(async () => provider), catalog: async () => [{ ...model, id: agent.model.model }],
    estimate: () => 0, tokens: Buffer.byteLength,
    requestInput: (_id, request) => jsonSchemaInputText(request), parseDiff: parseUnifiedDiff,
  };
  let saved: RunStartRecord | undefined;
  const results: EvalRunInputResult[] = [];
  const runStore: EvalRunStore = {
    requireRole: async () => {}, ownerName: async () => agent.name,
    agent: async () => agent, activeCases: async () => cases,
    hasArchivedCases: rejectOutbound,
    cases: rejectOutbound, eligibleAgents: rejectOutbound, run: rejectOutbound, runs: rejectOutbound,
    results: async () => results, existing: async () => undefined,
    async start(record) {
      // Mirror the JSON snapshot boundary owned by the PostgreSQL adapter.
      saved = structuredClone(record);
      const { snapshot, plannedRequests, maxAttempts } = saved;
      return {
        id: runId, owner, ownerName: agent.name, status: 'queued', createdAt: new Date().toISOString(),
        startedAt: null, completedAt: null, datasetVersion: snapshot.dataset.version,
        scorerVersion: EVAL_SCORER_VERSION, configuration: snapshot.configuration,
        plannedRequests, maxAttempts, caseCount: cases.length, inputCount: snapshot.dataset.inputs.length,
        attempts: 0, unsettledAttempts: 0, cost: { knownUsd: 0, complete: true }, metrics: null, failure: null,
      };
    },
  };
  const workerStore = {
    claim: async () => saved && ({
      snapshot: saved.snapshot, maxAttempts: saved.maxAttempts,
      deadline: Date.now() + 10_000, scorerVersion: EVAL_SCORER_VERSION,
    }),
    recover: rejectOutbound,
    reserve: vi.fn(async () => true),
    releaseAttempt: vi.fn(async () => {}),
    recordAttempt: vi.fn(async (_id: string, _amount: number | null) => {}),
    async saveResult(_id, result) { results.push(EvalRunInputResult.parse(result)); },
    finish: vi.fn<EvalWorkerStore['finish']>(async () => {}),
  } satisfies EvalWorkerStore;
  let job: Promise<void> | undefined;
  const worker = new EvalWorker(workerStore, models, async (_id, task) => { job = task(); await job; }, rejectOutbound);
  const runs = new EvalRuns(runStore, models, worker.schedule);
  return {
    agent, results, workerStore, models,
    preview: () => runs.preview(actor, owner.id, options),
    async launch() {
      const preview = await runs.preview(actor, owner.id, options);
      if (!preview.planId) throw new Error(preview.issue ?? 'Missing offline plan');
      const run = await runs.start(actor, owner.id, { options, planId: preview.planId, requestId: runId });
      if (!job || !saved) throw new Error('Offline eval was not scheduled');
      return { run, snapshot: saved.snapshot, finished: job };
    },
  };
}

describe('L06 exercise location cases', () => {
  it.each(L06_SCORING_CASES)('$name', ({ label, fixture, findings, expected }) => {
    const frozen = sourceCase(label, fixture);
    validateEvalFixture(frozen.fixture!, parseUnifiedDiff);
    const score = scoreEvalInput([label], findings, findings.length, 0);
    expect(score.metrics).toMatchObject(expected);
    expect(score.outcomes[0]).toMatchObject({ expectation: label.expectation, passed: expected.casesPassed === 1 });
    expect(score.outcomes[0]?.actual).toEqual(expected.matched || expected.forbidden ? findings : []);
  });

  it('aggregates the eight cases and lowers labeled precision for the forbidden hit', () => {
    const frozen = L06_SCORING_CASES.map(({ label, findings }) => scoreEvalInput([label], findings, findings.length, 0).metrics);
    expect(aggregateEvalMetrics(frozen)).toEqual({
      matched: 3, missed: 2, forbidden: 1, unjudged: 3, grounded: 7, dropped: 0, casesPassed: 5, casesScored: 8,
      recall: 3 / 5, precision: 3 / 4, grounding: 1,
    });
  });
});

it('keeps a dispatched run on its frozen cases, dataset version, configuration, and model', async () => {
  const originalLabel = L06_SENSITIVITY_CASES[0]!;
  const source = [sourceCase(originalLabel), sourceCase({
    ...originalLabel, id: '00000000-0000-4000-8000-000000000999', name: 'Later input',
  }, { ...L06_SENSITIVITY_FIXTURE, metadata: { title: 'Second distinct review input' } })];
  let resume!: () => void;
  const pause = new Promise<void>((resolve) => { resume = resolve; });
  const { provider, requests } = scriptedProvider(async () => { if (requests.length === 1) await pause; });
  const originalPrompt = L06_SENSITIVITY_PROMPTS[1].systemPrompt;
  const test = offlineRun(provider, originalPrompt, source);
  const { run, snapshot, finished } = await test.launch();
  try {
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(test.results).toHaveLength(0);
    const later = source[1]!;
    later.name = 'Edited source case';
    later.revision = 2;
    if (later.expectation?.kind !== 'must_find') throw new Error('Expected a positive case');
    later.expectation.startLine = 9;
    later.expectation.endLine = 9;
    later.fixture!.metadata.title = 'Updated replay input';
    test.agent.version = 2;
    test.agent.systemPrompt = 'Review with the updated instructions.';
    test.agent.model.model = 'l06-updated-reviewer';
    test.agent.skills[0]!.version = 2;
    test.agent.skills[0]!.body = 'Updated skill text.';
    const current = await test.preview();
    expect(current.datasetVersion).not.toBe(run.datasetVersion);
    expect(current.configuration).toMatchObject({ agentVersion: 2, model: { model: 'l06-updated-reviewer' }, skills: [{ version: 2 }] });
  } finally {
    resume();
    await finished;
  }
  expect(snapshot.dataset.version).toBe(run.datasetVersion);
  expect(snapshot.configuration).toEqual(run.configuration);
  expect(run.configuration).toMatchObject({ agentVersion: 1, model: { provider: model.provider, model: model.id }, skills: [{ version: 1 }] });
  expect(test.results[1]?.outcomes[0]).toMatchObject({ name: 'Later input', revision: 1, expectation: originalLabel.expectation, passed: true });
  expect(test.workerStore.finish.mock.calls).toEqual([[run.id, expect.objectContaining({ casesPassed: 2 }), null]]);
  expect(vi.mocked(test.models.llm).mock.calls).toEqual([[model.provider]]);
  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect(request).toMatchObject({ model: model.id, maxRetries: 0, transportRetries: 0 });
    expect(request.messages[0]?.content).toContain(originalPrompt);
    expect(request.messages[1]?.content).toContain(skill.body);
  }
  expect(requests[1]?.messages[1]?.content).toContain('Second distinct review input');
});

it('changes only the assembled system prompt across the three sequential sensitivity conditions', async () => {
  const { provider, requests } = scriptedProvider();
  const observations = [];
  for (const condition of L06_SENSITIVITY_PROMPTS) {
    const test = offlineRun(provider, condition.systemPrompt, L06_SENSITIVITY_CASES.map((label) => sourceCase(label)));
    const { run, snapshot, finished } = await test.launch();
    await finished;
    expect(run).toMatchObject({ inputCount: 1, caseCount: 3, plannedRequests: 1, maxAttempts: 1 });
    expect(test.workerStore.reserve).toHaveBeenCalledTimes(1);
    expect(test.workerStore.recordAttempt.mock.calls).toEqual([[run.id, 0]]);
    expect(test.workerStore.releaseAttempt).not.toHaveBeenCalled();
    const result = test.results[0];
    if (!result) throw new Error(`No result for the ${condition.id} condition`);
    expect(test.workerStore.finish.mock.calls).toEqual([[run.id, result.metrics, null]]);
    const { promptVersion: _prompt, fingerprint: _fingerprint, ...controls } = snapshot.configuration;
    observations.push({ id: condition.id, controls, datasetVersion: run.datasetVersion, scorerVersion: run.scorerVersion, metrics: result.metrics });
  }

  expect(requests).toHaveLength(3);
  for (const [index, request] of requests.entries()) {
    expect(request).toMatchObject({ model: model.id, maxRetries: 0, transportRetries: 0, maxTokens: requests[0]?.maxTokens });
    expect(request.messages[0]?.content).toContain(L06_SENSITIVITY_PROMPTS[index]!.systemPrompt);
    expect(request.messages[1]).toEqual(requests[0]?.messages[1]);
    expect(request.schema).toBe(requests[0]?.schema);
  }
  expect(new Set(observations.map(({ datasetVersion }) => datasetVersion)).size).toBe(1);
  expect(observations.every(({ scorerVersion }) => scorerVersion === EVAL_SCORER_VERSION)).toBe(true);
  for (const observation of observations) expect(observation.controls).toEqual(observations[0]?.controls);

  const metrics = observations.map(({ id, metrics: counts }) => ({
    condition: id,
    recall: `${counts.matched}/${counts.matched + counts.missed}`,
    precision: `${counts.matched}/${counts.matched + counts.forbidden}`,
    grounding: `${counts.grounded}/${counts.grounded + counts.dropped}`,
    invalidCitations: counts.dropped,
    casesPassed: `${counts.casesPassed}/${counts.casesScored}`,
  }));
  expect(metrics).toEqual([
    { condition: 'baseline', recall: '1/2', precision: '1/2', grounding: '2/3', invalidCitations: 1, casesPassed: '1/3' },
    { condition: 'modified', recall: '2/2', precision: '2/2', grounding: '2/2', invalidCitations: 0, casesPassed: '3/3' },
    { condition: 'poor', recall: '0/2', precision: '0/1', grounding: '1/2', invalidCitations: 1, casesPassed: '0/3' },
  ]);
  console.table(metrics);
});

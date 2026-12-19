import { describe, expect, it, vi } from 'vitest';
import type { EvalCaseDetail, EvalRunInputResult, LLMProvider, ModelInfo } from '@devdigest/shared';
import { jsonSchemaInputText, OpenRouterProvider, structuredInputText } from '@devdigest/reviewer-core';
import { OpenAIProvider } from '../../adapters/llm/openai.js';
import { AnthropicProvider, anthropicInputText } from '../../adapters/llm/anthropic.js';
import { parseUnifiedDiff } from '../../adapters/git/diff-parser.js';
import { previewEvalRun, buildEvalDataset, evalHash } from './run-plan.js';
import { EvalWorker } from './worker.js';
import { EVAL_SCORER_VERSION, type EvalAgent, type EvalModels, type EvalWorkerStore } from './ports.js';

const patch = [
  'diff --git a/src/sample.ts b/src/sample.ts', '--- a/src/sample.ts', '+++ b/src/sample.ts',
  '@@ -1 +1,2 @@', ' export const base = 1;', '+export const sample = 2;',
].join('\n');
const owner = { kind: 'agent', id: '00000000-0000-4000-8000-000000000001' } as const;
const review = { verdict: 'approve', summary: 'Review complete.', score: 100, findings: [] };
const providerFactories = {
  openai: (fetch: typeof globalThis.fetch) => new OpenAIProvider('test', fetch),
  anthropic: (fetch: typeof globalThis.fetch) => new AnthropicProvider('test', fetch),
  openrouter: (fetch: typeof globalThis.fetch) => new OpenRouterProvider('test', { fetch }),
};
type Provider = keyof typeof providerFactories;

function item(id: string, title?: string): EvalCaseDetail {
  return {
    id, revision: 1, owner, name: 'Sample ' + id, expectation: { kind: 'clean' },
    source: null, notes: null, latest: null, state: 'active',
    fixture: { rawDiff: patch, metadata: { title }, context: {}, omissions: [] },
  };
}

function workerFor(provider: LLMProvider, allowRetry: boolean, {
  cases = [item('one')], deadlineMs = 15_000, strategy = 'single-pass',
}: { cases?: EvalCaseDetail[]; deadlineMs?: number; strategy?: EvalAgent['strategy'] } = {}) {
  const model = { provider: provider.id, model: 'example-reviewer' };
  const agent: EvalAgent = {
    id: owner.id, name: 'Reviewer', version: 1, model, systemPrompt: 'Review changes.',
    strategy, repoIntel: false, skills: [],
  };
  const catalog: ModelInfo[] = [{ id: model.model, provider: model.provider, contextLength: 65_536, structuredOutput: true }];
  const estimate = vi.fn((_model: ModelInfo, input: number, output: number) => (input + output) / 1_000_000);
  const models: EvalModels = {
    llm: async () => provider, tokens: (value) => Buffer.byteLength(value),
    catalog: async () => catalog, estimate, parseDiff: parseUnifiedDiff,
    requestInput: (id, request) => id === 'anthropic' ? anthropicInputText(request) : jsonSchemaInputText(request),
  };
  const dataset = buildEvalDataset(owner, agent.name, cases);
  const plan = previewEvalRun(dataset, agent, catalog, models, { allowRetry });
  if (!plan.snapshot) throw new Error(plan.preview.issue ?? 'Missing eval plan');
  const results: EvalRunInputResult[] = [];
  const store = {
    claim: vi.fn(async () => ({
      snapshot: structuredClone(plan.snapshot!), maxAttempts: plan.preview.maxAttempts!,
      deadline: Date.now() + deadlineMs, scorerVersion: EVAL_SCORER_VERSION,
    })),
    recover: vi.fn(async () => []),
    reserve: vi.fn(async () => true),
    releaseAttempt: vi.fn(async () => {}),
    recordAttempt: vi.fn(async (_id: string, _costUsd: number | null) => {}),
    saveResult: vi.fn(async (_id: string, result: EvalRunInputResult) => { results.push(result); }),
    finish: vi.fn(async () => {}),
  } satisfies EvalWorkerStore;
  let job: Promise<void> | undefined;
  const worker = new EvalWorker(store, models, async (_id, task) => { job = task(); await job; }, vi.fn());
  return {
    execute: async () => { worker.schedule('run'); await job; }, store, results,
    snapshot: plan.snapshot, preview: plan.preview, models, agent, dataset, catalog, estimate,
  };
}

function response(provider: Provider, valid: boolean, cost = .002) {
  const payload = valid ? review : { broken: 'Provider repair evidence'.repeat(100) };
  if (provider === 'anthropic') {
    return Response.json({ content: [{ type: 'tool_use', input: payload }], usage: { input_tokens: 12, output_tokens: 7, cost } });
  }
  return Response.json({
    choices: [{ message: { content: JSON.stringify(payload) } }],
    usage: { prompt_tokens: 12, completion_tokens: 7, cost },
  });
}

describe('eval provider attempt boundary', () => {
  it.each(Object.keys(providerFactories) as Provider[])('makes one HTTP request on rate limit with %s and retries disabled', async (provider) => {
    const fetch = vi.fn(async () => Response.json({ error: { message: 'private diagnostics' } }, { status: 429 }));
    const result = workerFor(providerFactories[provider](fetch), false);
    await result.execute();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.store.recordAttempt.mock.calls).toEqual([['run', null]]);
    expect(result.store.finish).toHaveBeenCalledWith('run', null, expect.stringContaining('Sample one'));
    expect(result.store.finish.mock.calls).not.toEqual(expect.arrayContaining([[expect.anything(), expect.anything(), expect.stringContaining('private diagnostics')]]));
  });

  it.each(Object.keys(providerFactories) as Provider[])('shares one opt-in attempt between schema repair and transport with %s', async (provider) => {
    const fetch = vi.fn()
      .mockImplementationOnce(async () => response(provider, false))
      .mockImplementationOnce(async () => Response.json({}, { status: 429 }))
      .mockImplementation(async () => response(provider, true));
    const result = workerFor(providerFactories[provider](fetch), true);
    await result.execute();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.store.recordAttempt.mock.calls).toEqual([['run', .002], ['run', null]]);
    expect(result.store.finish).toHaveBeenCalledWith('run', null, expect.stringContaining('Sample one'));
  });

  it('keeps completed results and settled cost when a later input fails schema validation', async () => {
    const fetch = vi.fn()
      .mockImplementationOnce(async () => response('openrouter', true))
      .mockImplementationOnce(async () => response('openrouter', false));
    const result = workerFor(providerFactories.openrouter(fetch), false, {
      cases: [item('one', 'First change'), item('two', 'Second change')],
    });
    await result.execute();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.results).toHaveLength(1);
    expect(result.results[0]?.outcomes[0]).toMatchObject({ name: 'Sample one', passed: true });
    expect(result.store.recordAttempt.mock.calls).toEqual([['run', .002], ['run', .002]]);
    expect(result.store.finish).toHaveBeenCalledWith('run', null, expect.stringContaining('Sample two'));
  });

  it.each(Object.keys(providerFactories) as Provider[])('disables transport and repair retry for %s', async (provider) => {
    const network = vi.fn(async () => { throw new Error('The transport failed'); });
    const invalid = vi.fn(async () => response(provider, false, 0));
    const failedTransport = workerFor(providerFactories[provider](network), false);
    const failedRepair = workerFor(providerFactories[provider](invalid), false);
    await failedTransport.execute();
    await failedRepair.execute();
    expect(network).toHaveBeenCalledTimes(1);
    expect(invalid).toHaveBeenCalledTimes(1);
    expect(failedTransport.store.recordAttempt.mock.calls).toEqual([['run', null]]);
    expect(failedRepair.store.recordAttempt.mock.calls).toEqual([['run', 0]]);
    expect(failedRepair.store.finish).toHaveBeenCalledWith('run', null, expect.stringContaining('Sample one'));
  });

  it.each([false, true])('does not send after a delayed HTTP response outlives the deadline (retry: %s)', async (allowRetry) => {
    const fetch = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return Response.json({ error: { message: 'Rate limited' } }, {
        status: 429, headers: { 'retry-after-ms': '100' },
      });
    });
    const result = workerFor(providerFactories.openai(fetch), allowRetry, { deadlineMs: 60 });
    await result.execute();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.store.recordAttempt.mock.calls).toEqual([['run', null]]);
    expect(result.store.finish).toHaveBeenCalledWith('run', null, expect.stringContaining('run deadline'));
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.store.recordAttempt).toHaveBeenCalledTimes(1);
  });

  it('gives the worker sole ownership of retry when SDK backoff would outlive the adapter timeout', async () => {
    const fetch = vi.fn()
      .mockImplementationOnce(async () => Response.json({}, { status: 429, headers: { 'retry-after-ms': '125' } }))
      .mockImplementationOnce(async () => response('openai', true, 0))
      .mockImplementation(async () => response('openai', true));
    const provider = providerFactories.openai(fetch);
    const complete = provider.completeStructured.bind(provider);
    provider.completeStructured = (request) => complete({ ...request, timeoutMs: 40 });
    const result = workerFor(provider, true);
    await result.execute();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.store.recordAttempt.mock.calls).toEqual([['run', null], ['run', 0]]);
    expect(result.store.recordAttempt.mock.invocationCallOrder[0]).toBeLessThan(fetch.mock.invocationCallOrder[1]!);
    expect(result.store.finish).toHaveBeenCalledWith('run', expect.any(Object), null);
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

function wireInput(provider: Provider, options?: RequestInit) {
  if (!options) throw new Error('Expected a provider request');
  const payload = JSON.parse(String(options.body));
  return provider === 'anthropic'
    ? structuredInputText(
      payload.system ? [{ role: 'system', content: payload.system }, ...payload.messages] : payload.messages,
      { tools: payload.tools, tool_choice: payload.tool_choice },
    )
    : structuredInputText(payload.messages, payload.response_format);
}

describe('agrees with the confirmed plan at HTTP dispatch', () => {
  it.each([
    { provider: 'openai', strategy: 'single-pass', requestCount: 1 },
    { provider: 'anthropic', strategy: 'map-reduce', requestCount: 2 },
    { provider: 'openrouter', strategy: 'map-reduce', requestCount: 2 },
  ] as const)('forecasts $strategy $provider inputs and a bounded schema repair', async ({ provider, strategy, requestCount }) => {
    const fetch = vi.fn(async (_url: unknown, _options?: RequestInit): Promise<Response> => response(provider, true));
    fetch.mockImplementationOnce(async () => response(provider, false));
    const one = item('one');
    one.fixture!.rawDiff += '\n' + patch.replaceAll('sample.ts', 'other.ts');
    const result = workerFor(providerFactories[provider](fetch), true, { cases: [one, { ...one, id: 'two' }], strategy });
    expect(result.preview).toMatchObject({ inputs: 1, cases: 2, plannedRequests: requestCount, maxAttempts: 2 * requestCount });
    const chunks = Object.values(result.snapshot.chunks).flat();
    const expectedCharge = (chunks.reduce((total, chunk) => total + chunk.inputTokens + chunk.repair!.inputTokens, 0)
      + result.snapshot.outputTokens * result.preview.maxAttempts) / 1_000_000;
    expect(result.preview.estimatedCost).toBe(expectedCharge);
    await result.execute();
    expect(fetch).toHaveBeenCalledTimes(requestCount + 1);
    expect(result.store.recordAttempt.mock.calls).toEqual(Array.from({ length: requestCount + 1 }, () => ['run', .002]));
    const approved = [chunks[0]!, chunks[0]!.repair!, ...chunks.slice(1)];
    for (const [i, [, options]] of fetch.mock.calls.entries()) {
      const input = wireInput(provider, options);
      expect(evalHash(input)).toBe(approved[i]!.requestHash);
      expect(Buffer.byteLength(input)).toBe(approved[i]!.inputTokens);
      expect(JSON.parse(String(options?.body)).max_tokens).toBe(result.snapshot.outputTokens);
      expect(input).not.toContain('Provider repair evidence');
    }
    if (requestCount > 1) {
      expect(wireInput(provider, fetch.mock.calls[0]![1])).toContain('src/sample.ts');
      expect(wireInput(provider, fetch.mock.calls[2]![1])).toContain('src/other.ts');
    }
    expect(result.results[0]?.outcomes).toHaveLength(2);
  });

  it('rejects an adapter body that differs from the confirmed input without charging or retrying', async () => {
    const fetch = vi.fn(async () => response('openai', true));
    const provider = providerFactories.openai(fetch);
    const complete = provider.completeStructured.bind(provider);
    provider.completeStructured = (request) => complete({
      ...request,
      messages: [...request.messages, { role: 'user', content: 'Unconfirmed change' }],
    });
    const result = workerFor(provider, true);
    await result.execute();
    expect(fetch).not.toHaveBeenCalled();
    expect(result.store.releaseAttempt).toHaveBeenCalledWith('run');
    expect(result.store.recordAttempt).not.toHaveBeenCalled();
    expect(result.store.finish).toHaveBeenCalledWith('run', null, expect.stringContaining('Preview and confirm a new run'));
  });

  it.each(['git', 'classic'] as const)('sends only the requested file from a %s unified diff', async (format) => {
    const fetch = vi.fn(async (_url: unknown, _options?: RequestInit) => response('openai', true));
    const example = item('example');
    const other = patch.replaceAll('sample.ts', 'sample.ts.extra').replace('sample = 2', 'neighbor = 7');
    const raw = patch + '\n' + other;
    example.fixture!.rawDiff = format === 'git' ? raw : raw.replace(/^diff --git .*\n/gm, '');
    const run = workerFor(providerFactories.openai(fetch), false, { cases: [example], strategy: 'map-reduce' });
    await run.execute();
    expect(fetch).toHaveBeenCalledTimes(2);
    const input = fetch.mock.calls.map(([, options]) => wireInput('openai', options));
    expect(input[0]).toContain('+export const sample = 2;');
    expect(input[0]).not.toContain('neighbor = 7');
    expect(input[1]).toContain('+export const neighbor = 7;');
    expect(input[1]).not.toContain('sample = 2');
  });

  it('discloses token, request plan and estimate changes before a baseline replay', () => {
    const result = workerFor(providerFactories.openai(async () => response('openai', true)), false);
    const updatedModels = result.catalog.map((model) => ({ ...model, maxOutputTokens: 2048 }));
    const replay = previewEvalRun(result.dataset, result.agent, updatedModels, result.models, {
      allowRetry: true, baselineId: 'saved-run',
    }, result.snapshot);
    expect(replay.preview.differences).toEqual(expect.arrayContaining(
      ['Retry policy', 'Model token limits', 'Provider request plan', 'Estimated cost'],
    ));
    expect(replay.preview.configuration?.model).toEqual(result.preview.configuration?.model);
  });
});

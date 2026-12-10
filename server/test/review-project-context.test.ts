import { describe, expect, it, vi } from 'vitest';
import type { RunTrace, StructuredRequest } from '@devdigest/shared';
import { MockGitClient, MockLLMProvider } from '../src/adapters/mocks.js';
import { AppError } from '../src/platform/errors.js';
import type { Container } from '../src/platform/container.js';
import { RunBus } from '../src/platform/sse.js';
import { ReviewRunExecutor, type ReviewJob } from '../src/modules/reviews/run-executor.js';
import type { PullRow, ReviewRepository } from '../src/modules/reviews/repository.js';

function job(runId: string, attachments: ReviewJob['attachments']): ReviewJob {
  return {
    runId,
    agent: {
      id: runId, name: runId, provider: 'openai', model: 'test', systemPrompt: 'Review',
      repoIntel: false, strategy: 'single-pass', version: 1,
    } as ReviewJob['agent'],
    skills: [],
    skillBodies: [],
    skillConfigurationFailed: false,
    attachments,
  };
}

describe('Project Context in review execution', () => {
  it.each([
    { launchBase: 'pinned-base', refreshedBase: 'later-base', expected: 'pinned-base', inputLimit: 100_000 },
    { launchBase: null, refreshedBase: 'legacy-base', expected: 'legacy-base', inputLimit: 100_000 },
    { launchBase: null, refreshedBase: null, expected: null, inputLimit: 100_000 },
    { launchBase: 'pinned-base', refreshedBase: 'later-base', expected: 'pinned-base', inputLimit: 100 },
  ])('pins the launch revision and isolates failures ($expected, $inputLimit tokens)', async ({
    launchBase, refreshedBase, expected, inputLimit,
  }) => {
    const runBus = new RunBus();
    const llm = new MockLLMProvider('openai', {
      structured: { verdict: 'approve', summary: 'Reviewed', score: 100, findings: [] },
    });
    const refreshPull = vi.fn(async (pull: PullRow) => ({ ...pull, baseSha: refreshedBase }));
    const readDocument = vi.fn(async (_workspace: string, _repo: string, revision: string, path: string) => {
      if (path === 'specs/missing.md') throw new AppError('project_context_document_missing', 'The document is missing');
      return { content: `Architecture at ${revision}` };
    });
    const modelBudget = vi.fn(async () => ({
      inputLimit, advisoryThreshold: Math.min(8000, Math.floor(inputLimit / 10)), outputTokens: 4096,
    }));
    const container = {
      runBus, llm: async () => llm, git: new MockGitClient(),
      intent: { refreshPull, resolve: async () => undefined },
      projectContext: { readDocument, modelBudget, countTokens: (_model: string, text: string) => ({
        tokens: text.length, estimated: true,
      }) },
    } as unknown as Container;
    const store = {
      insertReview: vi.fn(async () => ({ id: 'review' })),
      insertFindings: vi.fn(async () => []),
      markReviewed: vi.fn(async () => undefined),
      completeAgentRun: vi.fn<ReviewRepository['completeAgentRun']>(async () => true),
      saveRunTrace: vi.fn<ReviewRepository['saveRunTrace']>(async () => undefined),
    };
    const repository = {
      ...store, transaction: (work: (repo: typeof store) => Promise<unknown>) => work(store),
    } as unknown as ReviewRepository;
    const direct = { kind: 'agent' } as const;
    const skill = { kind: 'skill', name: 'Architecture review' } as const;

    await new ReviewRunExecutor(container, repository).executeRuns(
      'workspace',
      { id: 'pr', repoId: 'repo', number: 1, title: 'Change', author: 'Author', baseSha: launchBase } as PullRow,
      { id: 'repo', owner: 'owner', name: 'repo' } as Parameters<ReviewRunExecutor['executeRuns']>[2],
      [
        job('missing', [{ path: 'specs/missing.md', source: skill }]),
        job('attached', [{ path: 'specs/rules.md', source: direct }]),
        job('empty', []),
      ],
    );

    expect(refreshPull).toHaveBeenCalledTimes(1);
    const traces = new Map<string, RunTrace>(store.saveRunTrace.mock.calls.map(([id, trace]) => [id, trace]));
    expect(store.completeAgentRun).toHaveBeenCalledWith('empty', expect.objectContaining({ status: 'done' }));
    expect(traces.get('empty')?.specs_read).toEqual([]);
    expect(store.completeAgentRun).toHaveBeenCalledWith('missing', expect.objectContaining({
      status: 'failed', error: expect.stringMatching(/specs\/missing\.md.*Architecture review.*Skills/),
    }));
    expect(traces.get('missing')?.specs_read).toEqual([]);
    expect(traces.get('missing')?.prompt_assembly.specs).toBeNull();

    const dispatched = llm.calls.filter(({ method }) => method === 'completeStructured')
      .map(({ req }) => req as StructuredRequest<unknown>);
    if (expected && inputLimit > 100) {
      expect(dispatched).toHaveLength(2);
      expect(readDocument.mock.calls).toEqual([
        ['workspace', 'repo', expected, 'specs/missing.md'],
        ['workspace', 'repo', expected, 'specs/rules.md'],
      ]);
      const context = traces.get('attached')?.prompt_assembly.specs;
      expect(context).toContain(`Architecture at ${expected}`);
      expect(dispatched[0]?.messages[1]?.content).toContain(context);
      expect(traces.get('attached')?.project_context).toMatchObject({
        revision: expected, documents: [{ path: 'specs/rules.md' }],
        block_tokens: { tokens: context?.length, estimated: true },
      });
    } else if (!expected) {
      expect(dispatched).toHaveLength(1);
      expect(readDocument).not.toHaveBeenCalled();
      expect(store.completeAgentRun).toHaveBeenCalledWith('attached', expect.objectContaining({
        status: 'failed', error: expect.stringContaining('PR base commit is unavailable'),
      }));
    } else {
      expect(dispatched).toHaveLength(1);
      expect(store.completeAgentRun).toHaveBeenCalledWith('attached', expect.objectContaining({
        status: 'failed',
        error: expect.stringMatching(/estimated at \d+ tokens.*limit is 100 tokens.*Agents → Context/),
      }));
      expect(traces.get('attached')?.specs_read).toEqual([]);
      expect(traces.get('attached')?.project_context).toBeUndefined();
    }
    expect(dispatched.at(-1)?.messages[1]?.content).not.toContain('## Project context');
  });
});

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/postgres-js';
import { FindingPreview, PrListItem } from '@devdigest/shared';
import { ReviewRepository } from '../src/modules/reviews/repository.js';
import { ReviewService } from '../src/modules/reviews/service.js';
import { startPg, dockerAvailable, type PgFixture } from './helpers/pg.js';
import { waitForPrRuns } from './helpers/runs.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { seed } from '../src/db/seed.js';
import { MockLLMProvider, MockEmbedder, MockGitClient, MockGitHubClient } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { eq, inArray } from 'drizzle-orm';
import type { Intent, Review, RunTrace, StructuredRequest } from '@devdigest/shared';
import { OpenRouterProvider } from '@devdigest/reviewer-core';

const hasDocker = await dockerAvailable();
const d = hasDocker ? describe : describe.skip;

const config = () => loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv);

/**
 * A unified diff touching src/config.ts (line 11 added) so grounding can keep a
 * finding on line 11 and drop one on line 999 / a non-existent file.
 */
const DIFF = `diff --git a/src/config.ts b/src/config.ts
--- a/src/config.ts
+++ b/src/config.ts
@@ -10,3 +10,4 @@
   port: 3000,
+  stripeKey: "sk_live_xxx",
   redisUrl: x,`;

/** A Review fixture: one valid finding (line 11), one hallucinated (line 999). */
const REVIEW_FIXTURE: Review = {
  verdict: 'request_changes',
  summary: 'Hardcoded Stripe secret introduced.',
  score: 42,
  findings: [
    {
      id: 'f-valid',
      severity: 'CRITICAL',
      category: 'security',
      title: 'Hardcoded Stripe secret key',
      file: 'src/config.ts',
      start_line: 11,
      end_line: 11,
      rationale: 'A live Stripe key is committed in source.',
      suggestion: 'Move the key to an environment variable.',
      confidence: 0.95,
      kind: 'finding',
    },
    {
      id: 'f-halluc',
      severity: 'WARNING',
      category: 'bug',
      title: 'Phantom finding on a line not in the diff',
      file: 'src/config.ts',
      start_line: 999,
      end_line: 999,
      rationale: 'This line does not exist in the diff.',
      confidence: 0.5,
      kind: 'finding',
    },
  ],
};

let repoSeq = 0;
async function setupRepoAndPr(db: PgFixture['handle']['db'], workspaceId: string) {
  const name = `payments-api-${repoSeq++}`;
  const [repo] = await db
    .insert(t.repos)
    .values({ workspaceId, owner: 'acme', name, fullName: `acme/${name}` })
    .returning();
  const [pr] = await db
    .insert(t.pullRequests)
    .values({
      workspaceId,
      repoId: repo!.id,
      number: 482,
      title: 'Add rate limiting',
      author: 'marisa.koch',
      branch: 'feat/rl',
      base: 'main',
      headSha: 'a1b2c3d4',
      additions: 1,
      deletions: 0,
      filesCount: 1,
      status: 'needs_review',
      body: 'Add rate limiting. Closes #471.',
    })
    .returning();
  // persist the patch so the reviewer can reconstruct a diff (MockGit also returns one)
  await db.insert(t.prFiles).values({
    prId: pr!.id,
    path: 'src/config.ts',
    additions: 1,
    deletions: 0,
    patch: '@@ -10,3 +10,4 @@\n   port: 3000,\n+  stripeKey: "sk_live_xxx",\n   redisUrl: x,',
  });
  return { repo: repo!, pr: pr! };
}

d('A2 reviews + agents (Testcontainers pg)', () => {
  let pg: PgFixture;
  let workspaceId: string;

  beforeAll(async () => {
    pg = await startPg();
    await seed(pg.handle.db);
    const [ws] = await pg.handle.db.select().from(t.workspaces);
    workspaceId = ws!.id;
  });
  afterAll(async () => {
    await pg?.stop();
  });

  function appWith(structured: unknown, provider: 'openai' | 'anthropic' = 'openai') {
    return buildApp({
      config: config(),
      db: pg.handle.db,
      overrides: {
        embedder: new MockEmbedder(),
        git: new MockGitClient({ diff: DIFF }),
        llm: {
          [provider]: new MockLLMProvider(provider, { structured }),
        },
      },
    });
  }

  it('scopes estimate history and applies the 20-run window to both metrics', async () => {
    const { db } = pg.handle;
    const { pr } = await setupRepoAndPr(db, workspaceId);
    const [foreign] = await db.insert(t.workspaces).values({ name: 'Foreign estimate workspace' }).returning();
    const foreignPr = (await setupRepoAndPr(db, foreign!.id)).pr;
    const [agent, sibling] = await db.insert(t.agents).values(['Estimate agent', 'Other estimate agent'].map((name) => ({
      workspaceId, name, provider: 'openai' as const, model: 'estimate-model', systemPrompt: 'Review',
    }))).returning();
    const anchor = Date.now() - 60_000;
    const sample = { workspaceId, prId: pr.id, agentId: agent!.id, status: 'done', provider: 'openai', model: agent!.model };
    const [costA, costB] = await db.insert(t.agentRuns).values([
      { ...sample, durationMs: 10, ranAt: new Date(anchor) },
      { ...sample, durationMs: 20, ranAt: new Date(anchor - 1) },
      { ...sample, durationMs: 9000, ranAt: new Date(anchor - 2) },
      ...Array.from({ length: 17 }, (_, i) => ({ ...sample, ranAt: new Date(anchor - i - 3) })),
      { ...sample, durationMs: 1000, ranAt: new Date(anchor - 20) },
      ...[
        { workspaceId: foreign!.id, prId: foreignPr.id },
        { provider: 'anthropic' },
        { model: 'old-model' },
        { agentId: sibling!.id },
        { status: 'failed' },
        { ranAt: new Date(anchor - 31 * 24 * 60 * 60 * 1000) },
      ].map((override) => ({ ...sample, durationMs: 9999, ranAt: new Date(anchor + 1), ...override })),
    ]).returning();
    await db.insert(t.runTraces).values([costA!, costB!].map(({ id }) => ({
      runId: id, trace: { log: [{ usage: { attempt_id: id, cost_usd: 0 } }] },
    })));
    const app = await appWith(REVIEW_FIXTURE);
    try {
      const url = `/pulls/${pr.id}/review-estimates`;
      const response = await app.inject({ url });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toContainEqual(expect.objectContaining({ id: agent!.id, duration_ms: 20, cost_usd: null }));
      expect((await app.inject({ url: `/pulls/${foreignPr.id}/review-estimates` })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('pages saved multi-agent runs in workspace order, including repeat launches for the same PR', async () => {
    const { db } = pg.handle;
    const { repo, pr } = await setupRepoAndPr(db, workspaceId);
    const [foreign] = await db.insert(t.workspaces).values({ name: 'Foreign run history' }).returning();
    const foreignPr = (await setupRepoAndPr(db, foreign!.id)).pr;
    const olderId = '00000000-0000-4000-8000-000000000001';
    const newerId = '00000000-0000-4000-8000-000000000002';
    const ranAt = new Date('2026-12-19T12:00:00.000Z');
    const [, , foreignRun] = await db.insert(t.multiAgentRuns).values([
      { id: olderId, workspaceId, prId: pr.id, ranAt },
      { id: newerId, workspaceId, prId: pr.id, ranAt },
      { workspaceId: foreign!.id, prId: foreignPr.id, ranAt: new Date('2026-12-20T12:00:00.000Z') },
    ]).returning();
    await db.insert(t.agentRuns).values({ workspaceId, prId: pr.id, status: 'done' });
    const app = await appWith(REVIEW_FIXTURE);
    try {
      const url = '/multi-agent-runs?limit=1';
      const summary = { pr_number: pr.number, pr_title: pr.title, repo_full_name: repo.fullName, ran_at: ranAt.toISOString() };
      const first = await app.inject({ url });
      expect(first.statusCode).toBe(200);
      expect(first.json()).toEqual({ runs: [{ id: newerId, ...summary }], next_cursor: newerId });
      const next = await app.inject({ url: `${url}&cursor=${newerId}` });
      expect(next.statusCode).toBe(200);
      expect(next.json()).toEqual({ runs: [{ id: olderId, ...summary }], next_cursor: null });
      expect((await app.inject({ url: `${url}&cursor=${foreignRun!.id}` })).json()).toEqual({ runs: [], next_cursor: null });
      expect((await app.inject({ url: `${url}&cursor=invalid` })).statusCode).toBe(422);
      expect((await app.inject({ url: `/multi-agent-runs/${newerId}` })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('launches the selected children concurrently, keeps membership, and rolls back a failed launch', async () => {
    const { db } = pg.handle;
    const { pr } = await setupRepoAndPr(db, workspaceId);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = vi.fn();
    class GroupProvider extends MockLLMProvider {
      override async completeStructured<T>(request: StructuredRequest<T>) {
        started(request.model);
        await gate;
        if (request.model === 'gpt-4.1-mini') throw new Error('Grouped reviewer failed');
        return super.completeStructured(request);
      }
    }
    const app = await buildApp({ config: config(), db, overrides: {
      embedder: new MockEmbedder(),
      git: new MockGitClient({ diff: DIFF }),
      llm: {
        openai: new GroupProvider('openai', { structured: REVIEW_FIXTURE }),
        openrouter: new MockLLMProvider('openrouter', { structured: {
          summary: 'Review rate limiting', in_scope: ['Rate limiter'], out_of_scope: [],
        } satisfies Intent }),
      },
    } });
    try {
      const add = async (name: string, model: string) => {
        const response = await app.inject({ method: 'POST', url: '/agents', payload: {
          name, provider: 'openai', model, system_prompt: 'Review', repo_intel: false,
        } });
        expect(response.statusCode).toBe(201);
        return response.json().id as string;
      };
      const pass = await add('group-success', 'gpt-4.1');
      const fail = await add('group-failure', 'gpt-4.1-mini');
      await add('group-unselected', 'gpt-4.1-nano');
      const launch = (agentIds: string[]) => app.inject({
        method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentIds },
      });
      expect((await launch([pass, pass])).statusCode).toBe(422);

      const write = ReviewRepository.prototype.createAgentRun;
      const spy = vi.spyOn(ReviewRepository.prototype, 'createAgentRun')
        .mockImplementation(function (this: ReviewRepository, values) {
          if (values.agentId === fail) return Promise.reject(new Error('Child insert failed'));
          return write.call(this, values);
        });
      try {
        expect((await launch([pass, fail])).statusCode).toBe(500);
        expect(await db.select().from(t.multiAgentRuns).where(eq(t.multiAgentRuns.prId, pr.id))).toEqual([]);
        expect(await db.select().from(t.agentRuns).where(eq(t.agentRuns.prId, pr.id))).toEqual([]);
        expect(started).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }

      const startedResponse = await launch([pass, fail]);
      expect(startedResponse.statusCode).toBe(200);
      const saved = startedResponse.json();
      expect(saved.runs.map((run: { agent_id: string }) => run.agent_id)).toEqual([pass, fail]);
      const url = `/multi-agent-runs/${saved.multi_agent_run_id}`;
      const live = await app.inject({ url });
      expect(live.statusCode).toBe(200);
      expect(live.json().children.map((child: { status: string }) => child.status)).toEqual(['running', 'running']);
      await vi.waitFor(async () => {
        const current = (await app.inject({ url })).json();
        const outcomes = current.children.map(({ status, error }: { status: string; error: string | null }) => ({ status, error }));
        expect(started.mock.calls.map(([model]) => model), JSON.stringify(outcomes))
          .toEqual(expect.arrayContaining(['gpt-4.1', 'gpt-4.1-mini']));
      }, { timeout: 5_000 });
      release();
      await waitForPrRuns(db, pr.id, { expected: 2 });
      const second = await launch([pass]);
      expect(second.statusCode).toBe(200);
      expect(second.json().multi_agent_run_id).not.toBe(saved.multi_agent_run_id);
      await waitForPrRuns(db, pr.id, { expected: 3 });
      await db.delete(t.agents).where(eq(t.agents.id, fail));
      const finished = await app.inject({ url });
      expect(finished.statusCode).toBe(200);
      expect(finished.json().children).toHaveLength(2);
      expect(finished.json().children).toEqual(expect.arrayContaining([
        expect.objectContaining({ agent_id: pass, status: 'done', findings: [expect.objectContaining({ title: REVIEW_FIXTURE.findings[0]!.title })] }),
        expect.objectContaining({ agent_id: fail, agent_name: 'group-failure', status: 'failed', findings: [] }),
      ]));
    } finally {
      release();
      await app.close();
    }
  });

  it('classifies intent separately, reuses it for review, and refreshes an edited PR', async () => {
    const { db } = pg.handle;
    const { pr } = await setupRepoAndPr(db, workspaceId);
    const title = 'Limit anonymous requests';
    const detail = {
      title,
      head_sha: 'a'.repeat(40),
      body: 'Throttle anonymous traffic to protect the public API. Closes #471. [Plan](docs/plan.md)',
      updated_at: '2026-11-29T09:00:00Z',
    };
    const github = new MockGitHubClient({ detail });
    const git = new MockGitClient({ diff: DIFF, files: { 'docs/plan.md': 'Apply the documented request budget.' } });
    const classifier = new MockLLMProvider('openrouter', { structured: {
      summary: 'Protect public endpoints', in_scope: ['Anonymous traffic'], out_of_scope: ['Authentication'],
    } satisfies Intent });
    const reviewer = new MockLLMProvider('openai', { structured: REVIEW_FIXTURE });
    const app = await buildApp({ config: config(), db, overrides: { github, git, llm: { openrouter: classifier, openai: reviewer } } });

    try {
      const intentUrl = `/pulls/${pr.id}/intent`;
      const empty = await app.inject({ url: intentUrl });
      expect(empty.statusCode).toBe(200);
      expect(empty.json()).toBeNull();
      expect(classifier.calls).toHaveLength(0);

      const setting = await app.inject({ method: 'PUT', url: '/settings', payload: {
        feature_models: { review_intent: { provider: 'openrouter', model: 'test/flash' } },
      } });
      expect(setting.statusCode).toBe(200);
      const agent = await app.inject({ method: 'POST', url: '/agents', payload: {
        name: 'Intent test reviewer', provider: 'openai', model: 'test/primary', system_prompt: 'Review',
      } });
      expect(agent.statusCode).toBe(201);
      const started = await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId: agent.json().id } });
      expect(started.statusCode).toBe(200);
      const [first] = await waitForPrRuns(db, pr.id, { expected: 1 });
      expect(first?.status).toBe('done');
      const firstResult = await app.inject({ url: `/runs/${first!.id}/findings` });
      expect(firstResult.json().usage.intent).toMatchObject({ requests: 1, outcome: 'succeeded' });
      const kept = (await app.inject({ url: intentUrl })).json();
      expect(kept).toMatchObject({ model: 'test/flash', summary: 'Protect public endpoints', stale: false });

      const classify = classifier.calls.filter(({ method }) => method === 'completeStructured');
      expect(classify).toHaveLength(1);
      expect(JSON.stringify(classify[0])).toContain('mock issue');
      expect(JSON.stringify(classify[0])).toContain('Apply the documented request budget.');
      expect(JSON.stringify(classify[0])).toContain('src/config.ts');
      expect(JSON.stringify(classify[0])).not.toContain('sk_live_xxx');
      const review = reviewer.calls.find(({ method }) => method === 'completeStructured');
      expect(review?.req).toMatchObject({ model: 'test/primary' });
      expect(JSON.stringify(review)).toContain('Protect public endpoints');

      const rerun = await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId: agent.json().id } });
      expect(rerun.statusCode).toBe(200);
      await waitForPrRuns(db, pr.id, { expected: 2 });
      const cached = await app.inject({ url: `/runs/${rerun.json().runs[0].run_id}/findings` });
      expect(cached.json().usage.intent).toMatchObject({ requests: 0, outcome: 'cached' });

      const foreign = await db.insert(t.workspaces).values({ name: 'Intent isolation' }).returning();
      const inaccessible = await setupRepoAndPr(db, foreign[0]!.id);
      expect((await app.inject({ url: `/pulls/${inaccessible.pr.id}/intent` })).statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url: `/pulls/${inaccessible.pr.id}/intent` })).statusCode).toBe(404);

      detail.body = '';
      detail.updated_at = '2026-11-29T10:00:00Z';
      await db.update(t.pullRequests).set({ body: detail.body }).where(eq(t.pullRequests.id, pr.id));
      expect((await app.inject({ url: intentUrl })).json().stale).toBe(true);
      const refreshed = await app.inject({ method: 'POST', url: intentUrl });
      expect(refreshed.statusCode).toBe(200);
      expect(refreshed.json()).toMatchObject({ confidence: 'low', stale: false });
      expect(classifier.calls.filter(({ method }) => method === 'completeStructured')).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it('saves one failed intent attempt and two review attempts for a single run', async () => {
    const { db } = pg.handle;
    const { pr } = await setupRepoAndPr(db, workspaceId);
    const reply = (content: string, finishReason: string, cost?: number) => Response.json({
      choices: [{ message: { content }, finish_reason: finishReason }],
      usage: { prompt_tokens: 80, completion_tokens: 20, cost },
    });
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(reply('{', 'length'))
      .mockResolvedValueOnce(reply('{}', 'stop', 0.004))
      .mockResolvedValueOnce(reply(JSON.stringify(REVIEW_FIXTURE), 'stop', 0.001));
    const app = await buildApp({
      config: config(), db,
      overrides: {
        github: new MockGitHubClient(),
        git: new MockGitClient({ diff: DIFF }),
        llm: { openrouter: new OpenRouterProvider('test', { fetch, maxRetries: 0 }) },
      },
    });
    try {
      const agent = await app.inject({ method: 'POST', url: '/agents', payload: {
        name: 'Usage reviewer', provider: 'openrouter', model: 'test/review', system_prompt: 'Review',
      } });
      expect(agent.statusCode).toBe(201);
      const started = await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId: agent.json().id } });
      expect(started.statusCode).toBe(200);
      const runs = await waitForPrRuns(db, pr.id, { expected: 1 });
      expect(runs).toHaveLength(1);
      expect(runs[0]?.status).toBe('done');
      const url = `/runs/${runs[0]!.id}/findings`;
      const result = await app.inject({ url });
      expect(result.statusCode).toBe(200);
      expect(result.json().usage).toMatchObject({
        partial: true,
        intent: {
          requests: 1, outcome: 'failed', last_attempt: 'output_limit',
          tokens_in: 80, tokens_out: 20, costs: { unknown_requests: 1 },
        },
        review: {
          model: 'test/review', requests: 2, outcome: 'succeeded',
          tokens_in: 160, tokens_out: 40,
          retries: { structured_output: 1, transport: 0 },
          costs: { provider_usd: 0.005, estimated_usd: 0, unknown_requests: 0 },
        },
      });
      const filtered = await app.inject({ url: `${url}?severity=WARNING` });
      expect(filtered.json().usage).toEqual(result.json().usage);
      expect(fetch).toHaveBeenCalledTimes(3);

      const other = await app.inject({ method: 'POST', url: '/agents', payload: {
        name: 'Second usage reviewer', provider: 'openrouter', model: 'test/review', system_prompt: 'Review',
      } });
      const agents = await db.select().from(t.agents).where(inArray(t.agents.id, [agent.json().id, other.json().id]));
      expect(agents).toHaveLength(2);
      fetch.mockResolvedValueOnce(reply(JSON.stringify({ summary: 'Review scope', in_scope: [], out_of_scope: [] }), 'stop', 0.001))
        .mockResolvedValueOnce(reply(JSON.stringify(REVIEW_FIXTURE), 'stop', 0.002))
        .mockResolvedValueOnce(reply(JSON.stringify(REVIEW_FIXTURE), 'stop', 0.002));
      const batch = await new ReviewService(app.container).runReview(workspaceId, pr.id, agents);
      await waitForPrRuns(db, pr.id, { expected: 3 });
      const results = await Promise.all(batch.runs.map(({ run_id }) =>
        app.inject({ url: `/runs/${run_id}/findings` })));
      const shared = results.map(entry => entry.json().usage.intent);
      expect(shared[0]).toMatchObject({ usage_id: expect.any(String), requests: 1, outcome: 'succeeded' });
      expect(shared[1]).toEqual(shared[0]);
      expect(fetch).toHaveBeenCalledTimes(6);
    } finally {
      await app.close();
    }
  });

  it('requires a URL preview before saving exactly one disabled skill and its initial version', async () => {
    const fetchMarkdown = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('# Imported contract checks'));
    const app = await buildApp({ config: config(), db: pg.handle.db });
    const fields = { name: 'Imported contract checks', description: '', body: '# Imported contract checks', type: 'custom' };
    const confirm = (token: string) => app.inject({ method: 'POST', url: '/skills/import', payload: { token, fields } });
    try {
      expect((await confirm(crypto.randomUUID())).statusCode).toBe(422);
      const preview = await app.inject({ method: 'POST', url: '/skills/import/preview', payload: {
        kind: 'url', url: 'https://github.com/demo/skills/blob/main/SKILL.md',
      } });
      expect(preview.statusCode).toBe(200);
      const draft = preview.json();
      expect(draft).toMatchObject({ source: 'imported_url', draft: fields });
      expect((await app.inject({ url: '/skills' })).json()).not.toContainEqual(expect.objectContaining({ name: fields.name }));
      const saved = await confirm(draft.token);
      expect(saved.statusCode).toBe(201);
      const skill = saved.json();
      expect(skill).toMatchObject({ ...fields, source: 'imported_url', enabled: false, version: 1,
        evidence_files: ['https://raw.githubusercontent.com/demo/skills/main/SKILL.md'] });
      expect((await app.inject({ url: `/skills/${skill.id}/versions` })).json()).toEqual([
        expect.objectContaining({ version: 1, body: fields.body }),
      ]);
      expect((await confirm(draft.token)).statusCode).toBe(422);
      expect(fetchMarkdown).toHaveBeenCalledTimes(1);
    } finally {
      fetchMarkdown.mockRestore();
      await app.close();
    }
  });

  it('shares new skills across workspaces and versions body edits atomically', async () => {
    const db = pg.handle.db;
    const [other] = await db.insert(t.workspaces).values({ name: 'Second skill workspace' }).returning();
    const [user] = await db.select().from(t.users).limit(1);
    const app = await buildApp({
      config: config(),
      db,
      overrides: {
        auth: {
          async currentUser() { return user!; },
          async currentWorkspace(request) {
            const { headers } = request as { headers: Record<string, string> };
            return headers['x-test-workspace'] ? other! : { id: workspaceId, name: 'Default' };
          },
        },
      },
    });
    const foreign = { 'x-test-workspace': 'other' };
    try {
      const [privateSkill] = await db.insert(t.skills).values({
        workspaceId, name: 'Existing private skill', body: 'Private project guidance', description: '',
        type: 'custom', source: 'manual',
      }).returning();
      expect((await app.inject({ url: '/skills' })).json()).toContainEqual(expect.objectContaining({ id: privateSkill!.id }));
      expect((await app.inject({ url: '/skills', headers: foreign })).json()).not.toContainEqual(expect.objectContaining({ id: privateSkill!.id }));
      expect((await app.inject({ url: `/skills/${privateSkill!.id}/versions`, headers: foreign })).statusCode).toBe(404);
      const response = await app.inject({ method: 'POST', url: '/skills', payload: {
        name: 'Workspace-wide rubric', body: '# Original\n  nested', description: '', type: 'rubric', enabled: true,
      } });
      expect(response.statusCode).toBe(201);
      const skill = response.json();
      const url = `/skills/${skill.id}`;
      expect((await app.inject({ url: '/skills', headers: foreign })).json()).toContainEqual({ ...skill, assigned_agents_count: 0 });

      const patch = (revision: string, fields: object) => app.inject({
        method: 'PUT', url, headers: foreign, payload: { revision, ...fields },
      });
      const metadataEdit = (await patch(skill.revision, { description: 'New description' })).json();
      expect(metadataEdit).toMatchObject({ version: 1, description: 'New description' });
      expect(metadataEdit.revision).not.toBe(skill.revision);
      const bodyEdit = (await patch(metadataEdit.revision, { body: '# Updated' })).json();
      expect(bodyEdit).toMatchObject({ version: 2, body: '# Updated' });
      expect((await patch(metadataEdit.revision, { name: 'Stale name' })).statusCode).toBe(409);
      expect((await app.inject({ method: 'POST', url: `${url}/restore`, payload: { version: 1, revision: bodyEdit.revision } })).json())
        .toMatchObject({ name: skill.name, description: 'New description', version: 3, body: skill.body });
      expect((await app.inject({ url: `${url}/versions` })).json().map((version: { body: string }) => version.body))
        .toEqual([skill.body, '# Updated', skill.body]);

      const { id: agentId } = (await app.inject({ method: 'POST', url: '/agents', payload: {
        name: 'Assignment reviewer', provider: 'openai', model: 'test', system_prompt: 'Review',
      } })).json();
      const assignments = `/agents/${agentId}/skills`;
      expect((await app.inject({ method: 'POST', url: assignments, payload: { skill_ids: [skill.id] } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: assignments, payload: { skill_ids: [crypto.randomUUID()] } })).statusCode).toBe(422);
      expect((await app.inject({ url: assignments })).json()).toMatchObject([{ skill_id: skill.id, order: 0 }]);
      expect((await app.inject({ url: assignments, headers: foreign })).statusCode).toBe(404);
      expect((await app.inject({ url: `${url}/stats`, headers: foreign })).json()).toMatchObject({ agents: [], runs: 0 });
      expect((await app.inject({ url: '/skills' })).json()).toContainEqual(expect.objectContaining({ id: skill.id, assigned_agents_count: 1 }));
      expect((await app.inject({ url: '/skills', headers: foreign })).json())
        .toContainEqual(expect.objectContaining({ id: skill.id, assigned_agents_count: 0 }));

      const deletion = (id: string, revision: string, headers?: typeof foreign) => app.inject({
        method: 'DELETE', url: `/skills/${id}?revision=${revision}`, headers,
      });
      const list = (await app.inject({ url: '/skills' })).json();
      const privateRevision = list.find((item: { id: string }) => item.id === privateSkill!.id).revision;
      const latestRevision = list.find((item: { id: string }) => item.id === skill.id).revision;
      expect((await deletion(privateSkill!.id, privateRevision, foreign)).statusCode).toBe(404);
      expect((await deletion(skill.id, skill.revision)).statusCode).toBe(409);
      expect((await deletion(skill.id, latestRevision)).statusCode).toBe(204);
      expect((await app.inject({ url: assignments })).json()).toEqual([]);
      expect((await app.inject({ url: `${url}/versions` })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('keeps a queued skill snapshot, applies new versions on later runs, and scopes skill stats', async () => {
    const db = pg.handle.db;
    const { pr } = await setupRepoAndPr(db, workspaceId);
    const [other] = await db.insert(t.workspaces).values({ name: 'Other skill workspace' }).returning();
    class MapProvider extends MockLLMProvider {
      override async completeStructured<T>(request: StructuredRequest<T>) {
        const result = await super.completeStructured(request);
        return request.messages.some(({ content }) => content.includes('+++ b/src/second.ts'))
          ? { ...result, data: request.schema.parse({ ...REVIEW_FIXTURE, findings: [] }) }
          : result;
      }
    }
    const llm = new MapProvider('openai', { structured: REVIEW_FIXTURE });
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    class DelayedGit extends MockGitClient {
      override async diff(...args: Parameters<MockGitClient['diff']>) {
        await gate;
        return super.diff(...args);
      }
    }
    const app = await buildApp({
      config: config(),
      db,
      overrides: { git: new DelayedGit({ diff: DIFF + '\n' + DIFF.replaceAll('config.ts', 'second.ts') }), llm: { openai: llm } },
    });
    try {
      const create = async (name: string, body: string) => {
        const response = await app.inject({ method: 'POST', url: '/skills',
          payload: { name, body, description: '', type: 'custom', enabled: true } });
        expect(response.statusCode).toBe(201);
        return response.json();
      };
      const a = await create('First skill', 'First original rule');
      const b = await create('Second skill', 'Second original rule');
      const { id: agentId } = (await app.inject({ method: 'POST', url: '/agents', payload: {
        name: 'Skill reviewer', provider: 'openai', model: 'test', system_prompt: 'Review', strategy: 'map-reduce',
      } })).json();
      const assignments = `/agents/${agentId}/skills`;
      expect((await app.inject({ method: 'POST', url: assignments, payload: { skill_ids: [b.id, a.id] } })).statusCode).toBe(200);
      const run = async () => {
        const response = await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId } });
        expect(response.statusCode).toBe(200);
        return response.json().runs[0].run_id as string;
      };
      const first = await run();
      for (const [skill, patch] of [[a, { body: 'First updated rule' }], [b, { enabled: false }]] as const) {
        expect((await app.inject({ method: 'PUT', url: `/skills/${skill.id}`, payload: { revision: skill.revision, ...patch } })).statusCode).toBe(200);
      }
      release();
      expect((await waitForPrRuns(db, pr.id, { expected: 1 }))[0]?.status).toBe('done');
      const second = await run();
      expect((await waitForPrRuns(db, pr.id, { expected: 2 })).map((row) => row.status)).toEqual(['done', 'done']);

      const prompts = llm.calls.filter((call) => call.method === 'completeStructured')
        .map((call) => (call.req as StructuredRequest<Review>).messages.map((message) => message.content).join('\n'));
      expect(prompts).toHaveLength(4);
      for (const prompt of prompts.slice(0, 2)) expect(prompt).toContain('Second original rule\n\nFirst original rule');
      for (const prompt of prompts.slice(2)) {
        expect(prompt).toContain('First updated rule');
        expect(prompt).not.toContain('Second original rule');
      }
      const firstTrace = (await app.inject({ url: `/runs/${first}/trace` })).json<RunTrace>();
      const secondTrace = (await app.inject({ url: `/runs/${second}/trace` })).json<RunTrace>();
      expect(firstTrace.skills_used)
        .toEqual([{ id: b.id, name: b.name, version: 1 }, { id: a.id, name: a.name, version: 1 }]);
      expect(secondTrace.skills_used).toEqual([{ id: a.id, name: a.name, version: 2 }]);
      expect(firstTrace.log.filter(({ msg }) => msg === 'Using 2 skills in the review prompt')).toHaveLength(1);
      expect(secondTrace.log.filter(({ msg }) => msg === 'Using 1 skill in the review prompt')).toHaveLength(1);

      const ownReviews = await db.select().from(t.reviews).where(inArray(t.reviews.runId, [first, second]));
      const findingRows = await db.select().from(t.findings).where(inArray(t.findings.reviewId, ownReviews.map((row) => row.id)));
      expect(findingRows).toHaveLength(2);
      await db.update(t.findings).set({ acceptedAt: new Date() }).where(eq(t.findings.id, findingRows[0]!.id));
      await db.update(t.findings).set({ dismissedAt: new Date() }).where(eq(t.findings.id, findingRows[1]!.id));
      const [foreignRun] = await db.insert(t.agentRuns).values({ workspaceId: other!.id, status: 'done' }).returning();
      await db.insert(t.runTraces).values({ runId: foreignRun!.id, trace: {
        first_dispatch_at: new Date().toISOString(),
        skill_snapshot: [{ id: a.id, name: a.name, version: 2 }],
      } });
      const stats = (await app.inject({ url: `/skills/${a.id}/stats` })).json();
      expect(stats).toMatchObject({
        runs: 2, findings: 2, accepted: 1, dismissed: 1, categories: [{ name: 'security', count: 2 }],
      });
      expect((await app.inject({ url: `/skills/${b.id}/stats` })).json()).toMatchObject({ runs: 1, findings: 1 });
    } finally {
      release();
      await app.close();
    }
  });

  it('counts findings from each agent’s latest attempt and limits the preview per PR', async () => {
    const db = pg.handle.db;
    const app = await buildApp({ config: config(), db, overrides: {
      github: new MockGitHubClient({ pulls: [] }),
    } });
    try {
      await app.ready();
      const { repo, pr } = await setupRepoAndPr(db, workspaceId);
      const { id: _id, ...base } = pr;
      const [second, empty, unlinked] = await db.insert(t.pullRequests).values([
        { ...base, number: pr.number + 1 },
        { ...base, number: pr.number + 2 },
        { ...base, number: pr.number + 3 },
      ]).returning();
      const [foreign] = await db.insert(t.workspaces).values({ name: 'Foreign review workspace' }).returning();
      const [agentA, agentB, agentC] = await db.select({ id: t.agents.id }).from(t.agents)
        .where(eq(t.agents.workspaceId, workspaceId));
      const run = { workspaceId, prId: pr.id, status: 'done', ranAt: new Date('2026-01-01') };
      const rerun = { ...run, ranAt: new Date('2026-01-02') };
      const [
        previousA, latestA, latestB, previousC, , secondRun, previousSecond, , emptyRun, previousEmpty,
      ] = await db.insert(t.agentRuns).values([
        { ...run, agentId: agentA!.id },
        { ...rerun, agentId: agentA!.id },
        { ...run, agentId: agentB!.id },
        { ...run, agentId: agentC!.id },
        { ...rerun, agentId: agentC!.id, status: 'failed' },
        { ...run, prId: second!.id, agentId: agentA!.id },
        { ...run, prId: second!.id, agentId: agentB!.id },
        { ...rerun, prId: second!.id, agentId: agentB!.id, status: 'running' },
        { ...rerun, prId: empty!.id, agentId: agentA!.id },
        { ...run, prId: empty!.id, agentId: agentA!.id },
        { ...rerun, workspaceId: foreign!.id, agentId: agentA!.id, status: 'failed', ranAt: new Date('2026-01-03') },
      ]).returning();
      const reviewFor = (r: typeof t.agentRuns.$inferSelect) => ({
        workspaceId, prId: r.prId!, agentId: r.agentId, runId: r.id, kind: 'review' as const,
      });
      const [
        previous, latest, otherAgent, failedAgentOld, secondReview, runningAgentOld, , emptyAgentOld,
        summary, foreignReview, unlinkedReview,
      ] = await db.insert(t.reviews).values([
        { ...reviewFor(previousA!), score: 70, createdAt: new Date('2026-01-02T00:02:00Z') },
        { ...reviewFor(latestA!), score: 54, createdAt: new Date('2026-01-02T00:01:00Z') },
        { ...reviewFor(latestB!), score: 55, createdAt: new Date('2026-01-02T00:03:00Z') },
        { ...reviewFor(previousC!), createdAt: new Date('2026-01-01') },
        reviewFor(secondRun!),
        reviewFor(previousSecond!),
        reviewFor(emptyRun!),
        reviewFor(previousEmpty!),
        { ...reviewFor(latestA!), score: 99, kind: 'summary', createdAt: new Date('2026-01-03') },
        { ...reviewFor(latestA!), score: 0, workspaceId: foreign!.id, createdAt: new Date('2026-01-04') },
        { workspaceId, prId: unlinked!.id, kind: 'review' },
      ]).returning();
      const finding = { file: 'src/input.ts', category: 'bug', confidence: 0.9, rationale: 'x'.repeat(400) };
      await db.insert(t.findings).values([
        ...[previous, failedAgentOld, runningAgentOld, emptyAgentOld, summary, foreignReview, unlinkedReview].map((r) => ({
          ...finding, reviewId: r!.id, title: 'Excluded critical', severity: 'CRITICAL', startLine: 1, endLine: 1,
        })),
        { ...finding, reviewId: latest!.id, title: 'Invalid severity', severity: 'INFO', startLine: 0, endLine: 0 },
        ...['SUGGESTION', 'CRITICAL', 'WARNING', 'CRITICAL', 'SUGGESTION'].map((severity, i) => ({
          ...finding, reviewId: latest!.id, title: `Finding ${i}`, severity, startLine: i + 1, endLine: i + 1,
        })),
        { ...finding, reviewId: otherAgent!.id, title: 'Other agent critical', severity: 'CRITICAL', startLine: 1, endLine: 1 },
        { ...finding, reviewId: otherAgent!.id, title: 'Other agent warning', severity: 'WARNING', startLine: 1, endLine: 1 },
        ...Array.from({ length: 100 }, (_, i) => ({
          ...finding, reviewId: secondReview!.id, title: `Suggestion ${i}`, severity: 'SUGGESTION', startLine: i + 1, endLine: i + 1,
        })),
      ]);
      const response = await app.inject({ url: `/repos/${repo.id}/pulls` });
      expect(response.statusCode).toBe(200);
      const rows = PrListItem.array().parse(response.json());
      const item = rows.find((row) => row.id === pr.id)!;
      expect(item.score).toBe(55);
      expect(item.findings_summary?.counts).toEqual({ critical: 3, warning: 2, suggestion: 2 });
      expect(item.findings_summary?.preview.map((entry) => entry.title)).toEqual(['Other agent critical', 'Finding 1', 'Finding 3']);
      expect(item.findings_summary?.preview[0]?.rationale).toHaveLength(280);
      const secondSummary = rows.find((row) => row.id === second!.id)?.findings_summary;
      expect(secondSummary?.counts).toEqual({ critical: 0, warning: 0, suggestion: 100 });
      expect(secondSummary?.preview.map((entry) => entry.title)).toEqual(['Suggestion 0', 'Suggestion 1', 'Suggestion 2']);
      expect(rows.find((row) => row.id === empty!.id)?.findings_summary).toEqual({
        counts: { critical: 0, warning: 0, suggestion: 0 }, preview: [],
      });
      expect(rows.find((row) => row.id === unlinked!.id)?.findings_summary).toBeNull();

      const fullResponse = await app.inject({ url: `/pulls/${pr.id}/findings` });
      expect(fullResponse.statusCode).toBe(200);
      const allFindings = FindingPreview.array().parse(fullResponse.json());
      expect(allFindings.map((entry) => entry.title)).toEqual([
        'Other agent critical', 'Finding 1', 'Finding 3', 'Other agent warning', 'Finding 2',
        'Finding 0', 'Finding 4',
      ]);
      const emptyResponse = await app.inject({ url: `/pulls/${empty!.id}/findings` });
      expect(emptyResponse.statusCode).toBe(200);
      expect(emptyResponse.json()).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('scopes reviews and finding actions to the workspace of the PR and the review', async () => {
    const { db } = pg.handle;
    const app = await appWith(REVIEW_FIXTURE);
    try {
      const { pr } = await setupRepoAndPr(db, workspaceId);
      const [foreign] = await db.insert(t.workspaces).values({ name: 'Review isolation' }).returning();
      const [localReview, foreignReview] = await db.insert(t.reviews).values([
        { workspaceId, prId: pr.id, kind: 'review' },
        { workspaceId: foreign!.id, prId: pr.id, kind: 'review' },
      ]).returning();
      const finding = {
        file: 'src/config.ts', startLine: 11, endLine: 11, severity: 'WARNING',
        category: 'bug', rationale: 'Check the configuration.', confidence: 0.9,
      };
      const [localFinding, foreignFinding] = await db.insert(t.findings).values([
        { ...finding, reviewId: localReview!.id, title: 'Local review finding' },
        { ...finding, reviewId: foreignReview!.id, title: 'Foreign review finding' },
      ]).returning();

      const response = await app.inject({ url: `/pulls/${pr.id}/reviews` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual([
        expect.objectContaining({ id: localReview!.id, findings: [expect.objectContaining({ id: localFinding!.id })] }),
      ]);

      const action = await app.inject({ method: 'POST', url: `/findings/${foreignFinding!.id}/accept` });
      expect(action.statusCode).toBe(404);
      const [stored] = await db.select().from(t.findings).where(eq(t.findings.id, foreignFinding!.id));
      expect(stored?.acceptedAt).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('returns the entire saved PR snapshot when refresh fails during replacement', async () => {
    const { db } = pg.handle;
    const commit = { sha: 'b2c3d4e5', message: 'Refine limiter', author: 'marisa.koch', committed_at: 'invalid-date' };
    const github = new MockGitHubClient({ detail: {
      body: 'Updated description.', additions: 5, deletions: 2, files_count: 1,
      files: [{ path: 'src/limiter.ts', additions: 5, deletions: 2 }],
      commits: [commit],
    } });
    const app = await buildApp({ config: config(), db, overrides: { github } });
    try {
      const { pr } = await setupRepoAndPr(db, workspaceId);
      await db.insert(t.prCommits).values({
        prId: pr.id, sha: pr.headSha, message: 'Add limiter', author: pr.author,
      });
      const url = `/pulls/${pr.id}`;

      const fallback = await app.inject({ url });
      expect(fallback.statusCode).toBe(200);
      expect(fallback.json()).toMatchObject({
        id: pr.id, body: pr.body, additions: 1, deletions: 0, files_count: 1,
        files: [{ path: 'src/config.ts', additions: 1, deletions: 0 }],
        commits: [{ sha: pr.headSha }],
      });

      commit.committed_at = '2026-01-02T00:00:00.000Z';
      const refreshed = await app.inject({ url });
      expect(refreshed.statusCode).toBe(200);
      expect(refreshed.json()).toMatchObject({ id: pr.id, body: 'Updated description.', commits: [commit] });
      expect(await db.select().from(t.prFiles).where(eq(t.prFiles.prId, pr.id)))
        .toMatchObject([{ path: 'src/limiter.ts' }]);
      expect(await db.select().from(t.prCommits).where(eq(t.prCommits.prId, pr.id)))
        .toMatchObject([{ sha: commit.sha }]);
    } finally {
      await app.close();
    }
  });

  it('keeps saved traces after PR deletion and removes them when the run is deleted', async () => {
    const { db } = pg.handle;
    const app = await appWith(REVIEW_FIXTURE);
    try {
      const { pr } = await setupRepoAndPr(db, workspaceId);
      const [run] = await db.insert(t.agentRuns).values({ workspaceId, prId: pr.id, status: 'done' }).returning();
      const runId = run!.id;
      const saved = { runId, trace: { log: [] } };
      await db.insert(t.runTraces).values(saved);
      const url = `/runs/${runId}/trace`;
      expect((await app.inject({ url })).statusCode).toBe(200);

      await db.delete(t.pullRequests).where(eq(t.pullRequests.id, pr.id));
      const response = await app.inject({ url });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject(saved.trace);

      await db.delete(t.agentRuns).where(eq(t.agentRuns.id, runId));
      expect(await db.select().from(t.runTraces).where(eq(t.runTraces.runId, runId))).toEqual([]);
      expect((await app.inject({ url })).statusCode).toBe(404);
      await expect(db.insert(t.runTraces).values(saved)).rejects.toMatchObject({ cause: { code: '23503' } });
    } finally {
      await app.close();
    }
  });

  it('requires membership and project scope for captured Project Context', async () => {
    const { db } = pg.handle;
    const { pr } = await setupRepoAndPr(db, workspaceId);
    const [outsider] = await db.insert(t.users).values({ name: 'Outside reviewer', email: 'outside@example.test' }).returning();
    const [viewer] = await db.insert(t.users).values({ name: 'Workspace viewer', email: 'viewer@example.test' }).returning();
    await db.insert(t.workspaceMembers).values({ workspaceId, userId: viewer!.id, role: 'viewer' });
    const [otherWorkspace] = await db.insert(t.workspaces).values({ name: 'Outside repository' }).returning();
    const [foreignRepo] = await db.insert(t.repos).values({
      workspaceId: otherWorkspace!.id, owner: 'acme', name: 'outside', fullName: 'acme/outside',
    }).returning();
    const diagnostic = 'Project Context could not read specs/architecture.md';
    const [run] = await db.insert(t.agentRuns).values({
      workspaceId, prId: pr.id, status: 'failed', error: diagnostic,
    }).returning();
    const runId = run!.id;
    const trace: RunTrace = {
      config: { agent: 'Reviewer', model: 'mock', source: 'local' },
      stats: { duration_ms: 10, tokens_in: 8, tokens_out: 2, findings: 0, grounding: '0/0 passed' },
      prompt_assembly: { system: '', user: '', specs: 'private architecture' },
      specs_read: ['specs/architecture.md'],
      project_context: {
        revision: 'a'.repeat(40),
        documents: [{ path: 'specs/architecture.md', content: 'private architecture', tokens: 2, estimated: false }],
        input_limit: null,
        advisory_threshold: null,
      },
      tool_calls: [],
      memory_pulled: [],
      raw_output: '',
      log: [],
    };
    const repo = new ReviewRepository(db);
    await repo.saveRunTrace(runId, trace);
    const app = await buildApp({ config: config(), db, overrides: {
      auth: {
        async currentWorkspace() { return { id: workspaceId, name: 'Default' }; },
        async currentUser(req) {
          const { headers } = req as { headers: Record<string, string> };
          return headers['x-workspace-viewer'] ? viewer! : outsider!;
        },
      },
    } });
    const url = `/runs/${runId}/trace`;
    const eventsUrl = `/runs/${runId}/events`;
    const historyUrl = `/pulls/${pr.id}/runs`;
    const viewerHeaders = { 'x-workspace-viewer': '1' };
    const readAsViewer = () => app.inject({ url, headers: viewerHeaders });
    try {
      expect((await app.inject({ url })).statusCode).toBe(404);
      expect((await app.inject({ url: eventsUrl })).statusCode).toBe(404);
      expect((await app.inject({ url: historyUrl })).json()).toEqual([]);
      expect((await app.inject({ url: historyUrl, headers: viewerHeaders })).json()).toMatchObject([{ error: diagnostic }]);
      expect((await readAsViewer()).json()).toMatchObject({ project_context: trace.project_context });

      await db.update(t.pullRequests).set({ repoId: foreignRepo!.id }).where(eq(t.pullRequests.id, pr.id));
      expect((await readAsViewer()).statusCode).toBe(404);
      expect((await app.inject({ url: eventsUrl, headers: viewerHeaders })).statusCode).toBe(404);
      expect((await app.inject({ url: historyUrl, headers: viewerHeaders })).json()).toEqual([]);
      await db.delete(t.pullRequests).where(eq(t.pullRequests.id, pr.id));
      expect((await readAsViewer()).statusCode).toBe(200);
      expect((await app.inject({ url })).statusCode).toBe(404);

      const { project_context: _evidence, ...legacyTrace } = trace;
      await db.update(t.runTraces).set({ trace: legacyTrace }).where(eq(t.runTraces.runId, runId));
      expect((await readAsViewer()).json()).toMatchObject({ specs_read: ['specs/architecture.md'] });
      expect((await app.inject({ url })).statusCode).toBe(404);
      await db.update(t.runTraces).set({ trace: { ...legacyTrace, specs_read: [], log: [
        { t: new Date().toISOString(), kind: 'error', msg: diagnostic },
      ] } }).where(eq(t.runTraces.runId, runId));
      expect((await readAsViewer()).json().log[0].msg).toBe(diagnostic);
      expect((await app.inject({ url })).statusCode).toBe(404);

      await db.delete(t.agentRuns).where(eq(t.agentRuns.id, runId));
      await expect(repo.saveRunTrace(runId, trace)).rejects.toEqual(new Error('Could not persist the run trace.'));
    } finally {
      await app.close();
    }
  });

  it('totals all review runs per scoped PR, including reruns and missing traces', async () => {
    const queries: string[] = [];
    const db = drizzle(pg.handle.sql, {
      schema: t.schema,
      logger: { logQuery: (query) => queries.push(query) },
    });
    const llm = new MockLLMProvider('openai');
    const app = await buildApp({ config: config(), db, overrides: {
      github: new MockGitHubClient({ pulls: [] }), llm: { openai: llm },
    } });
    try {
      await app.ready();
      const { repo, pr } = await setupRepoAndPr(db, workspaceId);
      const sibling = await setupRepoAndPr(db, workspaceId);
      const [foreignWs] = await db.insert(t.workspaces).values({ name: 'Other' }).returning();
      const foreign = await setupRepoAndPr(db, foreignWs!.id);
      const list = async () => {
        queries.length = 0;
        const res = await app.inject({ method: 'GET', url: `/repos/${repo.id}/pulls` });
        expect(res.statusCode).toBe(200);
        expect(queries.filter((q) => q.includes('"run_traces"'))).toHaveLength(1);
        return PrListItem.array().parse(res.json());
      };
      expect((await list()).map((item) => item.review_cost)).toEqual([null]);
      const { id: _id, ...base } = pr;
      await db.insert(t.pullRequests).values(Array.from({ length: 19 }, (_, i) => ({
        ...base, number: pr.number + 1 + i,
      })));
      const common = { workspaceId, prId: pr.id, status: 'done', ranAt: new Date('2026-01-02') };
      const [agentA, agentB] = await db.insert(t.agents).values(['A', 'B'].map(name => ({
        workspaceId, name, provider: 'openai' as const, model: 'test', systemPrompt: 'Review',
      }))).returning();
      const [older] = await db.insert(t.agentRuns).values({
        ...common, status: 'running', ranAt: new Date('2026-01-01'), agentId: agentA!.id,
      }).returning();
      // Include both a manual rerun and a different agent with the same start time.
      const rerun = '00000000-0000-4000-8000-000000000002';
      const otherAgent = '00000000-0000-4000-8000-000000000001';
      const foreignRun = '00000000-0000-4000-8000-000000000003';
      const siblingRun = '00000000-0000-4000-8000-000000000004';
      await db.insert(t.agentRuns).values([
        { ...common, id: rerun, status: 'running', agentId: agentA!.id },
        { ...common, id: otherAgent, agentId: agentB!.id },
        { ...common, id: siblingRun, prId: sibling.pr.id, ranAt: new Date('2026-01-03') },
        { ...common, workspaceId: foreignWs!.id, prId: foreign.pr.id },
        // Separate FKs allow a malformed import to reference a PR in another workspace.
        { ...common, id: foreignRun, workspaceId: foreignWs!.id, ranAt: new Date('2026-01-04') },
      ]);
      const usage = (attempt_id: string, cost_usd: number | null) => ({ usage: { attempt_id, cost_usd } });
      await db.insert(t.runTraces).values([
        { runId: older!.id, trace: { log: [usage('1', 0.005)] } },
        { runId: otherAgent, trace: { log: [usage('1', 0.007)] } },
        { runId: foreignRun, trace: { log: [usage('1', 9)] } },
        { runId: siblingRun, trace: { log: [usage('1', 8)] } },
      ]);
      const selected = async () => {
        const items = await list();
        expect(items).toHaveLength(20);
        expect(items.filter(item => item.review_cost === null)).toHaveLength(19);
        return items.find(item => item.id === pr.id)!.review_cost;
      };
      expect(await selected()).toEqual({ running: true, cost_usd: null });
      await db.update(t.agentRuns).set({ status: 'failed' }).where(eq(t.agentRuns.id, rerun));
      expect(await selected()).toEqual({ running: true, cost_usd: null });
      await db.update(t.agentRuns).set({ status: 'done' }).where(eq(t.agentRuns.id, older!.id));
      expect(await selected()).toEqual({ running: false, cost_usd: null });
      const writeLog = (log: unknown[]) => db.insert(t.runTraces).values({ runId: rerun, trace: { log } })
        .onConflictDoUpdate({ target: t.runTraces.runId, set: { trace: { log } } });
      const repair = usage('2', 0.00612);
      await writeLog([usage('1', 0.00412), repair, usage('3', 0.004), repair, { cost_usd: 0.01424 }]);
      const total = await selected();
      expect(total?.running).toBe(false);
      expect(total?.cost_usd).toBeCloseTo(0.02624, 12);
      const traceCost = async (id: string) => (await app.inject({ url: `/runs/${id}/trace` })).json().stats.cost_usd;
      expect(await traceCost(older!.id)).toBe(0.005);
      expect(await traceCost(rerun)).toBe(0.01424);
      expect((await app.inject({ url: `/runs/${foreignRun}/trace` })).statusCode).toBe(404);
      const history = await app.inject({ url: `/pulls/${pr.id}/runs` });
      expect(history.statusCode).toBe(200);
      const runSummaries = history.json();
      expect(runSummaries).toHaveLength(3);
      expect(runSummaries).toEqual(expect.arrayContaining([
        expect.objectContaining({ run_id: older!.id, cost_usd: 0.005 }),
        expect.objectContaining({ run_id: rerun, status: 'failed', cost_usd: 0.01424 }),
        expect.objectContaining({ run_id: otherAgent, cost_usd: 0.007 }),
      ]));
      await db.update(t.agentRuns).set({ status: 'running' }).where(eq(t.agentRuns.id, rerun));
      expect(await selected()).toEqual({ running: true, cost_usd: null });
      const runningHistory = await app.inject({ url: `/pulls/${pr.id}/runs` });
      expect(runningHistory.json()).toContainEqual(expect.objectContaining({ run_id: rerun, cost_usd: null }));
      await db.update(t.agentRuns).set({ status: 'done' }).where(eq(t.agentRuns.id, rerun));
      await writeLog([usage('1', 0)]);
      expect(await selected()).toEqual({ running: false, cost_usd: 0.012 });
      expect(await traceCost(rerun)).toBe(0);
      await db.update(t.runTraces).set({ trace: { log: [usage('1', 0)] } })
        .where(inArray(t.runTraces.runId, [older!.id, otherAgent]));
      expect(await selected()).toEqual({ running: false, cost_usd: 0 });
      await db.update(t.runTraces).set({ trace: { log: [usage('1', 0.02)] } })
        .where(eq(t.runTraces.runId, otherAgent));
      for (const log of [[usage('1', 1), usage('2', null)], [{ msg: 'legacy' }]]) {
        await writeLog(log);
        expect(await selected()).toEqual({ running: false, cost_usd: null });
        expect(await traceCost(rerun)).toBeNull();
      }
      await writeLog([usage('1', Number.MAX_VALUE)]);
      await db.update(t.runTraces).set({ trace: { log: [usage('1', Number.MAX_VALUE)] } })
        .where(eq(t.runTraces.runId, otherAgent));
      expect(await selected()).toEqual({ running: false, cost_usd: null });
      expect((await app.inject({ url: `/repos/${foreign.repo.id}/pulls` })).statusCode).toBe(404);
      expect(llm.calls).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it.each([
    { status: 'failed', duringSave: false },
    { status: 'cancelled', duringSave: false },
    { status: 'cancelled', duringSave: true },
  ] as const)('retains priced attempts in the saved $status trace (during save: $duringSave)', async ({ status, duringSave }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fixture = status === 'failed' ? {} : REVIEW_FIXTURE;
    class PausedProvider extends MockLLMProvider {
      override async completeStructured<T>(req: StructuredRequest<T>) {
        if (!duringSave) {
          started();
          await gate;
        }
        return super.completeStructured(req);
      }
    }
    const started = vi.fn();
    const markReviewed = ReviewRepository.prototype.markReviewed;
    const pauseSave = duringSave ? vi.spyOn(ReviewRepository.prototype, 'markReviewed')
      .mockImplementation(async function (this: ReviewRepository, prId, sha) {
        started();
        await gate;
        return markReviewed.call(this, prId, sha);
      }) : undefined;
    const llm = new PausedProvider('openai', { structured: fixture });
    const app = await buildApp({ config: config(), db: pg.handle.db, overrides: {
      github: new MockGitHubClient({ pulls: [] }), llm: { openai: llm },
      git: new MockGitClient({ diff: duringSave ? DIFF : DIFF + '\n' + DIFF.replace(/config\.ts/g, 'second.ts') }),
    } });
    try {
      const { repo, pr } = await setupRepoAndPr(pg.handle.db, workspaceId);
      const agent = (await app.inject({ method: 'POST', url: '/agents', payload: {
        name: 'Map', provider: 'openai', model: 'test', system_prompt: 'Review', strategy: 'map-reduce',
      } })).json();
      const trigger = await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`,
        payload: { agentId: agent.id } });
      const runId = trigger.json().runs[0].run_id;
      await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(1));
      const cancel = async () => (await app.inject({ method: 'POST', url: `/runs/${runId}/cancel` })).json();
      if (status === 'cancelled') {
        const stream = app.inject({ url: `/runs/${runId}/events` });
        expect(await cancel()).toEqual({ ok: true, cancelled: true });
        expect(await cancel()).toEqual({ ok: true, cancelled: false });
        const ended = await stream;
        expect(ended.statusCode).toBe(200);
        expect(ended.payload).toContain('Cancellation requested');
        const history = await app.inject({ url: `/pulls/${pr.id}/runs` });
        expect(history.json()).toContainEqual(expect.objectContaining({ run_id: runId, status: 'cancelled' }));
      }
      release();
      await vi.waitFor(async () => {
        const res = await app.inject({ url: `/repos/${repo.id}/pulls` });
        expect(res.json()[0].review_cost).toEqual({ running: false, cost_usd: 0.001 });
      });
      const trace = (await app.inject({ url: `/runs/${runId}/trace` })).json();
      expect(trace.log.filter((line: { usage?: unknown }) => line.usage)).toEqual([
        expect.objectContaining({ usage: { attempt_id: '1', cost_usd: 0.001 } }),
      ]);
      const reviews = await app.inject({ url: `/pulls/${pr.id}/reviews` });
      expect(reviews.json()).toEqual([]);
    } finally {
      release();
      pauseSave?.mockRestore();
      await app.close();
    }
  });

  it('agents CRUD', async () => {
    const app = await appWith(REVIEW_FIXTURE);

    const created = await app.inject({
      method: 'POST',
      url: '/agents',
      payload: {
        name: 'Test Reviewer',
        provider: 'openai',
        model: 'gpt-4.1',
        system_prompt: 'You are a reviewer.',
      },
    });
    expect(created.statusCode).toBe(201);
    const agent = created.json();
    expect(agent.version).toBe(1);

    const list = (await app.inject({ method: 'GET', url: '/agents' })).json();
    expect(list.some((a: { id: string }) => a.id === agent.id)).toBe(true);

    // a config change bumps version
    const updated = (
      await app.inject({
        method: 'PUT',
        url: `/agents/${agent.id}`,
        payload: { system_prompt: 'Updated prompt.' },
      })
    ).json();
    expect(updated.version).toBe(2);

    await app.close();
  });

  it('runs a review: map-reduce + grounding drops the hallucinated finding, keeps the valid one', async () => {
    const app = await appWith(REVIEW_FIXTURE);
    const { pr } = await setupRepoAndPr(pg.handle.db, workspaceId);

    const agent = (
      await app.inject({
        method: 'POST',
        url: '/agents',
        payload: { name: 'Sec', provider: 'openai', model: 'gpt-4.1', system_prompt: 'sec' },
      })
    ).json();

    const res = await app.inject({
      method: 'POST',
      url: `/pulls/${pr.id}/review`,
      payload: { agentId: agent.id },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.runs).toHaveLength(1);

    // runReview is fire-and-forget: wait for the background run, then read the
    // persisted reviews (the POST returns runIds, not the reviews themselves).
    await waitForPrRuns(pg.handle.db, pr.id, { expected: 1 });
    const reviews = (
      await app.inject({ method: 'GET', url: `/pulls/${pr.id}/reviews` })
    ).json();
    expect(reviews).toHaveLength(1);

    const review = reviews[0];
    expect(review.verdict).toBe('request_changes');
    // Score is derived from the GROUNDED findings, not the model's self-reported
    // 42: grounding keeps one CRITICAL (line 11) ⇒ 100 − 35 = 65.
    expect(review.score).toBe(65);
    // grounding kept only the valid finding (line 11), dropped the line-999 one
    expect(review.findings).toHaveLength(1);
    expect(review.findings[0].file).toBe('src/config.ts');
    expect(review.findings[0].start_line).toBe(11);

    // a run_traces document was written (single doc)
    const runId = body.runs[0].run_id;
    const trace = (await app.inject({ method: 'GET', url: `/runs/${runId}/trace` })).json();
    expect(trace.config.model).toBe('gpt-4.1');
    expect(trace.stats.grounding).toBe('1/2 passed');
    expect(trace.log).toContainEqual(expect.objectContaining({ msg: 'Using 0 skills in the review prompt' }));
    expect(trace.log).toContainEqual(expect.objectContaining({ usage: { attempt_id: '1', cost_usd: 0.001 } }));

    // agent_runs row populated for A5 to aggregate
    const [run] = await pg.handle.db.select().from(t.agentRuns).where(eq(t.agentRuns.id, runId));
    expect(run!.status).toBe('done');
    const lateCancel = await app.inject({ method: 'POST', url: `/runs/${runId}/cancel` });
    expect(lateCancel.json()).toEqual({ ok: true, cancelled: false });
    const [afterCancel] = await pg.handle.db.select().from(t.agentRuns).where(eq(t.agentRuns.id, runId));
    expect(afterCancel!.status).toBe('done');
    expect(run!.findingsCount).toBe(1);
    expect(run!.grounding).toBe('1/2 passed');

    await app.close();
  });

  it('dual-provider structured output: anthropic provider returns the same Review shape', async () => {
    const app = await appWith(REVIEW_FIXTURE, 'anthropic');
    const { pr } = await setupRepoAndPr(pg.handle.db, workspaceId);
    const agent = (
      await app.inject({
        method: 'POST',
        url: '/agents',
        payload: { name: 'Claude Rev', provider: 'anthropic', model: 'claude-x', system_prompt: 'rev' },
      })
    ).json();
    await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId: agent.id } });
    await waitForPrRuns(pg.handle.db, pr.id, { expected: 1 });
    const reviews = (
      await app.inject({ method: 'GET', url: `/pulls/${pr.id}/reviews` })
    ).json();
    expect(reviews[0].findings).toHaveLength(1);
    expect(reviews[0].model).toBe('claude-x');
    await app.close();
  });

  it('finding actions: accept, dismiss', async () => {
    const app = await appWith(REVIEW_FIXTURE);
    const { pr } = await setupRepoAndPr(pg.handle.db, workspaceId);
    const agent = (
      await app.inject({
        method: 'POST',
        url: '/agents',
        payload: { name: 'ActAgent', provider: 'openai', model: 'gpt-4.1', system_prompt: 's' },
      })
    ).json();
    await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId: agent.id } });
    await waitForPrRuns(pg.handle.db, pr.id, { expected: 1 });
    const reviews = (
      await app.inject({ method: 'GET', url: `/pulls/${pr.id}/reviews` })
    ).json();
    const findingId = reviews[0].findings[0].id;

    const accepted = (
      await app.inject({ method: 'POST', url: `/findings/${findingId}/accept` })
    ).json();
    expect(accepted.finding.accepted_at).not.toBeNull();

    const dismissed = (
      await app.inject({ method: 'POST', url: `/findings/${findingId}/dismiss` })
    ).json();
    expect(dismissed.finding.dismissed_at).not.toBeNull();
    expect(dismissed.finding.accepted_at).toBeNull();

    await app.close();
  });

  it('SSE: /runs/:id/events streams events and completes', async () => {
    const app = await appWith(REVIEW_FIXTURE);
    const { pr } = await setupRepoAndPr(pg.handle.db, workspaceId);
    const agent = (
      await app.inject({
        method: 'POST',
        url: '/agents',
        payload: { name: 'SseAgent', provider: 'openai', model: 'gpt-4.1', system_prompt: 's' },
      })
    ).json();
    // Wait for completion so this request exercises replay then stream closure.
    const body = (
      await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { agentId: agent.id } })
    ).json();
    const runId = body.runs[0].run_id;
    await waitForPrRuns(pg.handle.db, pr.id, { expected: 1 });

    const sse = await app.inject({ method: 'GET', url: `/runs/${runId}/events` });
    expect(sse.statusCode).toBe(200);
    expect(sse.headers['content-type']).toContain('text/event-stream');
    // The replay buffer should contain our log lines as SSE `data:` frames.
    expect(sse.payload).toContain('Starting review');
    expect(sse.payload).toContain('Citation grounding');
    const history = await app.inject({ url: `/pulls/${pr.id}/runs` });
    expect(history.json()).toContainEqual(expect.objectContaining({ run_id: runId, status: 'done' }));
    await app.close();
  });

  it('run all enabled agents reviews with each enabled agent', async () => {
    const app = await appWith(REVIEW_FIXTURE);
    const { pr } = await setupRepoAndPr(pg.handle.db, workspaceId);
    const body = (
      await app.inject({ method: 'POST', url: `/pulls/${pr.id}/review`, payload: { all: true } })
    ).json();
    // seed has 2 enabled agents; we may have created more above in this PR's ws.
    expect(body.runs.length).toBeGreaterThanOrEqual(2);
    await app.close();
  });

  it('logs only a safe warning when PR detail fetching or validation fails', async () => {
    const { db } = pg.handle;
    const github = new MockGitHubClient({ detail: { additions: 1.5, body: 'Private upstream PR body' } });
    vi.spyOn(github, 'getPullRequest').mockRejectedValueOnce(new Error('Private GitHub response'));
    const app = await buildApp({ config: config(), db, overrides: { github } });
    const warn = vi.spyOn(app.log, 'warn').mockImplementation(() => {});
    try {
      const { pr } = await setupRepoAndPr(db, workspaceId);
      const url = `/pulls/${pr.id}`;

      const fetchFallback = await app.inject({ url });
      const validationFallback = await app.inject({ url });
      for (const response of [fetchFallback, validationFallback]) {
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ id: pr.id, body: pr.body });
      }

      const message = 'PR detail refresh failed. Reading the persisted snapshot.';
      expect(warn.mock.calls).toEqual([[message], [message]]);
    } finally {
      warn.mockRestore();
      await app.close();
    }
  });
});

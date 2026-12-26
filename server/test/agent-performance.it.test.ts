import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AgentPerf } from '@devdigest/shared';
import { buildApp } from '../src/app.js';
import { MockGitClient, MockGitHubClient, MockLLMProvider } from '../src/adapters/mocks.js';
import { seed } from '../src/db/seed.js';
import * as t from '../src/db/schema.js';
import { agentPerformanceReader } from '../src/modules/agents/performance-repository.js';
import { readAgentPerformance } from '../src/modules/agents/performance.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const describePg = await dockerAvailable() ? describe : describe.skip;
const range = { mode: 'custom', start: '2025-03-09T05:00:00.000Z', end: '2025-03-10T04:00:00.000Z' } as const;
const url = '/agents/performance?' + new URLSearchParams(range);
const started = new Date(range.start);

describePg('/agents/performance', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let userId: string;

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId, userId } = await seed(pg.handle.db));
  });
  afterAll(async () => { await pg?.stop(); });

  it('uses scoped stored runs, findings, and charges without dispatching or changing them', async () => {
    const db = pg.handle.db;
    const [agent] = await db.select().from(t.agents)
      .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.name, 'General Reviewer')));
    const [pr] = await db.select().from(t.pullRequests).where(eq(t.pullRequests.workspaceId, workspaceId));
    const [foreign] = await db.insert(t.workspaces).values({ name: 'Other workspace' }).returning();
    const [otherRepo] = await db.insert(t.repos).values({
      workspaceId: foreign!.id, owner: 'other', name: 'private', fullName: 'other/private',
    }).returning();
    const [otherPr] = await db.insert(t.pullRequests).values({
      workspaceId: foreign!.id, repoId: otherRepo!.id, number: 1, title: 'Foreign PR',
      author: 'other', branch: 'feature', base: 'main', headSha: 'abc123',
    }).returning();
    const [group] = await db.insert(t.multiAgentRuns).values({ workspaceId, prId: pr!.id, ranAt: started }).returning();
    const run = { workspaceId, agentId: agent!.id, ranAt: started, status: 'done' };
    const [local, ci, historical, unknown] = await db.insert(t.agentRuns).values([
      { ...run, provider: 'openai', model: 'old', durationMs: 900, prId: pr!.id },
      { ...run, provider: 'openai', model: 'current', durationMs: 0, source: 'ci', findingsCount: 5 },
      { ...run, agentId: null, multiAgentRunId: group!.id, launchAgentId: randomUUID(), launchAgentName: 'Archived' },
      { ...run, agentId: null, status: 'failed' },
      { ...run, ranAt: new Date(range.end) },
      { ...run, ranAt: new Date(started.getTime() - 1) },
      { ...run, workspaceId: foreign!.id },
      { ...run, prId: otherPr!.id },
    ]).returning();
    const usage = { attempt_id: 'attempt', cost_usd: 0.25 };
    await db.insert(t.runTraces).values([
      { runId: local!.id, trace: { log: [{ usage }, { usage }], privateMessage: 'do not return' } },
      { runId: unknown!.id, trace: { log: [{ usage: { attempt_id: 'attempt', cost_usd: 0 } }] } },
    ]);
    const [foreignInstallation] = await db.insert(t.ciInstallations).values({
      workspaceId: foreign!.id, agentId: agent!.id, repo: 'other/private', targetType: 'gha',
    }).returning();
    await db.insert(t.ciRuns).values([
      { agentRunId: ci!.id, costUsd: 0.5 },
      { agentRunId: ci!.id, costUsd: 0.5 },
      { agentRunId: ci!.id, costUsd: 10, ciInstallationId: foreignInstallation!.id },
    ]);
    const [review, foreignReview, wrongPrReview] = await db.insert(t.reviews).values([
      { workspaceId, prId: pr!.id, runId: local!.id, kind: 'review' },
      { workspaceId: foreign!.id, prId: otherPr!.id, runId: local!.id, kind: 'review' },
      { workspaceId, prId: otherPr!.id, runId: local!.id, kind: 'review' },
    ]).returning();
    const finding = {
      reviewId: review!.id, file: 'test.ts', startLine: 1, endLine: 1, severity: 'WARNING',
      category: 'bug', title: 'Stored finding', rationale: 'Use a scoped fixture', confidence: 1,
    };
    await db.insert(t.findings).values([
      { ...finding, acceptedAt: started },
      { ...finding, dismissedAt: started },
      finding,
      { ...finding, reviewId: foreignReview!.id, acceptedAt: started },
      { ...finding, reviewId: wrongPrReview!.id, acceptedAt: started },
    ]);
    const before = { runs: await db.select().from(t.agentRuns), findings: await db.select().from(t.findings) };
    const model = new MockLLMProvider();
    const complete = vi.spyOn(model, 'complete').mockRejectedValue(new Error('Unexpected model call'));
    const structured = vi.spyOn(model, 'completeStructured').mockRejectedValue(new Error('Unexpected model call'));
    const github = new MockGitHubClient();
    const refresh = vi.spyOn(github, 'listPullRequests').mockRejectedValue(new Error('Unexpected refresh'));
    const app = await buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' }),
      db,
      overrides: { git: new MockGitClient(), github, llm: { openrouter: model, openai: model, anthropic: model } },
    });
    try {
      const response = await app.inject({ url });
      expect(response.statusCode, response.body).toBe(200);
      const data = AgentPerf.parse(response.json());
      expect(data.summary).toMatchObject({
        runs: 4, priced_runs: 3, total_cost_usd: 0.75, decisions: 2, avg_accept_rate: 0.5,
        most_active_agent: agent!.id,
      });
      const row = data.agents.find((entry) => entry.key === agent!.id);
      expect(row).toMatchObject({ runs: 2, avg_latency_ms: 450, avg_cost_usd: 0.375, decisions: 2 });
      expect(data.agents.find((entry) => entry.key === historical!.launchAgentId)).toMatchObject({
        runs: 1, agent_name: 'Archived', detail_agent_id: null,
      });
      expect(data.cost_by_model.map(({ value }) => value)).toEqual([0.5, 0.25, 0]);
      expect(response.body).not.toContain('do not return');
      const single = await readAgentPerformance(
        agentPerformanceReader(db), { workspaceId, userId, agentId: agent!.id }, range,
      );
      expect(single.agents).toEqual([row]);
      expect((await app.inject({ url: '/agents/performance?mode=custom&start=bad' })).statusCode).toBe(422);
      expect((await app.inject({ url: `/agents/${agent!.id}` })).statusCode).toBe(200);
      expect(complete).not.toHaveBeenCalled();
      expect(structured).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
      expect(await db.select().from(t.agentRuns)).toEqual(before.runs);
      expect(await db.select().from(t.findings)).toEqual(before.findings);

      await db.insert(t.ciRuns).values({ agentRunId: ci!.id, costUsd: 0.75 });
      const conflicting = AgentPerf.parse((await app.inject({ url })).json());
      expect(conflicting.summary).toMatchObject({ runs: 4, priced_runs: 2, total_cost_usd: 0.25 });
    } finally {
      await app.close();
    }
  });

  it('keeps one snapshot when a run commits after the catalog read', async () => {
    const db = pg.handle.db;
    const read = () => readAgentPerformance(agentPerformanceReader(db), { workspaceId, userId }, {
      mode: 'custom', start: '2024-01-01T00:00:00.000Z', end: '2024-01-02T00:00:00.000Z',
    });
    let pending: ReturnType<typeof read> | undefined;
    try {
      await db.transaction(async (writer) => {
        await writer.execute(sql`lock table agent_runs in access exclusive mode`);
        pending = read();
        await vi.waitFor(async () => {
          const [result] = await writer.execute<{ waiting: boolean }>(sql`select exists (
            select 1 from pg_locks where relation = 'agent_runs'::regclass and not granted
          ) as waiting`);
          expect(result?.waiting).toBe(true);
        }, { timeout: 5_000 });
        await writer.insert(t.agentRuns).values({ workspaceId, ranAt: new Date('2024-01-01T12:00:00Z') });
      });
      expect((await pending)?.summary.runs).toBe(0);
      expect((await read()).summary.runs).toBe(1);
    } finally {
      await pending;
    }
  });
});

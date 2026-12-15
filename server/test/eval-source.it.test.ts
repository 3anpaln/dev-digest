import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { EvalFindingPreview, Review } from '@devdigest/shared';
import { MockGitClient, MockLLMProvider, MockSecretsProvider } from '../src/adapters/mocks.js';
import { buildApp } from '../src/app.js';
import * as schema from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const patch = '@@ -1 +1,2 @@\n export const base = 1;\n+export const sample = 2;';
const diff = 'diff --git a/sample.ts b/sample.ts\n--- a/sample.ts\n+++ b/sample.ts\n' + patch;
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const output: Review = {
  verdict: 'comment', score: 80, summary: 'Check the sample.',
  findings: [{
    id: 'valid', title: 'Verify sample value', file: 'sample.ts', start_line: 2, end_line: 2,
    severity: 'WARNING', category: 'bug', confidence: 0.9, rationale: 'Check the new value.',
  }],
};

describe.skipIf(!(await dockerAvailable()))('SPEC-04 source evidence', () => {
  let pg: PgFixture;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let workspaceId: string;
  let prId: string;
  let agentId: string;
  let skillId: string;

  beforeAll(async () => {
    pg = await startPg();
    const db = pg.handle.db;
    ({ workspaceId } = await seed(db));
    const [repo] = await db.insert(schema.repos).values({
      workspaceId, owner: 'fixture', name: 'replay', fullName: 'fixture/replay',
    }).returning();
    const [pull] = await db.insert(schema.pullRequests).values({
      workspaceId, repoId: repo!.id, number: 1, title: 'Verify sample', author: 'fixture', branch: 'sample',
      base: 'main', baseSha, headSha, snapshotBaseSha: baseSha, snapshotHeadSha: headSha, filesCount: 1,
    }).returning();
    prId = pull!.id;
    await db.insert(schema.prFiles).values({ prId, path: 'sample.ts', patch });
    const [agent] = await db.insert(schema.agents).values({
      workspaceId, name: 'Replay reviewer', provider: 'openai', model: 'gpt-4.1', systemPrompt: 'Review changes.',
    }).returning();
    agentId = agent!.id;
    const [skill] = await db.insert(schema.skills).values({
      workspaceId, name: 'Manual replay skill', description: 'Review a fixture.', body: 'Review changes.',
      type: 'custom', source: 'manual',
    }).returning();
    skillId = skill!.id;
    app = await buildApp({
      db, config: loadConfig({ ...process.env, NODE_ENV: 'test' }),
      overrides: {
        git: new MockGitClient({ diff: '' }), secrets: new MockSecretsProvider(),
        llm: { openai: new MockLLMProvider('openai', { structured: output }) },
      },
    });
  });

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
  });

  async function reviewFinding() {
    const start = await app.inject({ method: 'POST', url: '/pulls/' + prId + '/review', payload: { agentId } });
    expect(start.statusCode, start.body).toBe(200);
    const runId: string = start.json().runs[0].run_id;
    await vi.waitFor(() => expect(app.container.runBus.isComplete(runId)).toBe(true), { timeout: 10_000 });
    const saved = await app.inject({ url: '/pulls/' + prId + '/reviews' });
    const review = saved.json().find((item: { run_id: string }) => item.run_id === runId);
    expect(review?.findings).toHaveLength(1);
    const id: string = review.findings[0].id;
    const accepted = await app.inject({ method: 'POST', url: '/findings/' + id + '/accept' });
    expect(accepted.statusCode, accepted.body).toBe(200);
    return { url: '/findings/' + id + '/eval-case-preview', id };
  }

  it('keeps exact saved evidence after the PR advances and excludes stale fallback patches from new evidence', async () => {
    const original = await reviewFinding();
    const db = pg.handle.db;
    await db.update(schema.pullRequests).set({ headSha: 'c'.repeat(40) }).where(eq(schema.pullRequests.id, prId));
    const stale = await reviewFinding();
    const preview = await app.inject({ url: original.url });
    expect(preview.statusCode, preview.body).toBe(200);
    const frozen = preview.json<EvalFindingPreview>();
    expect(frozen.fixture).toMatchObject({ rawDiff: diff, metadata: { baseSha, headSha, revisionSource: 'pr-snapshot' } });
    const unavailable = await app.inject({ url: stale.url });
    expect(unavailable.statusCode, unavailable.body).toBe(409);
    expect(unavailable.json().error.code).toBe('eval_replay_unavailable');

    const { revisionSource: _, ...metadata } = frozen.fixture.metadata;
    const [legacy] = await db.insert(schema.evalCases).values({
      workspaceId, ownerKind: 'agent', ownerId: agentId, name: 'Earlier capture', source: frozen.source,
      sourceFindingId: original.id, state: 'active', expectedOutput: frozen.expectation,
      fixture: { ...frozen.fixture, metadata },
    }).returning({ id: schema.evalCases.id });
    const detail = await app.inject({ url: '/eval/cases/' + legacy!.id });
    expect(detail.json()).toMatchObject({ state: 'legacy', fixture: { rawDiff: diff } });
    const plan = await app.inject({ method: 'POST', url: '/agents/' + agentId + '/eval-runs/preview', payload: {} });
    expect(plan.json().error.message).toContain('at least one eval case');
  });

  it('checks the actual hunk body and counts for manual cases before saving', async () => {
    const create = (rawDiff: string, startLine: number) => app.inject({
      method: 'POST', url: '/eval/cases', payload: {
        name: 'Manual fixture', owner: { kind: 'skill', id: skillId }, rawDiff,
        expectation: { kind: 'must_find', file: 'sample.ts', startLine },
      },
    });
    for (const bad of [diff + '\nfree text', diff + '\n+an undeclared line', diff.replace('+1,2', '+1,3')]) {
      const result = await create(bad, 400);
      expect(result.statusCode, result.body).toBe(422);
      expect(result.json().error.message).toContain('valid file hunks');
    }
    const withMarker = diff + '\n\\ No newline at end of file\n';
    const outside = await create(withMarker, 3);
    expect(outside.statusCode, outside.body).toBe(422);
    expect(outside.json().error.message).toContain('intersect a new-side hunk');
    const valid = await create(withMarker.replaceAll('\n', '\r\n'), 2);
    expect(valid.statusCode, valid.body).toBe(201);
    expect(valid.json()).toMatchObject({ state: 'active', fixture: { rawDiff: withMarker.replaceAll('\n', '\r\n') } });
  });
});

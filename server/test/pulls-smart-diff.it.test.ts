import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SmartDiffResponse } from '@devdigest/shared';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';
import { buildApp } from '../src/app.js';
import { MockGitHubClient } from '../src/adapters/mocks.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { loadConfig } from '../src/platform/config.js';

const describeWithDocker = await dockerAvailable() ? describe : describe.skip;

describeWithDocker('GET /pulls/:id/smart-diff', () => {
  let pg: PgFixture;

  beforeAll(async () => {
    pg = await startPg();
  });
  afterAll(async () => {
    await pg?.stop();
  });

  it('loads a cold snapshot, works offline afterwards, and scopes PRs and findings by workspace', async () => {
    const { db } = pg.handle;
    const { workspaceId } = await seed(db);
    const [otherWorkspace] = await db.insert(t.workspaces).values({ name: 'Other workspace' }).returning();

    async function createColdPull(workspaceId: string) {
      const [repo] = await db.insert(t.repos).values({
        workspaceId, owner: 'acme', name: 'smart-diff', fullName: 'acme/smart-diff',
      }).returning();
      const [pr] = await db.insert(t.pullRequests).values({
        workspaceId, repoId: repo!.id, number: 25, title: 'Update payment handling',
        author: 'developer', branch: 'work', base: 'main', headSha: 'a1b2c3d4', status: 'open',
      }).returning();
      return pr!.id;
    }

    const prId = await createColdPull(workspaceId);
    const otherPrId = await createColdPull(otherWorkspace!.id);
    const [review, otherReview] = await db.insert(t.reviews).values([
      { workspaceId, prId, kind: 'review' },
      { workspaceId: otherWorkspace!.id, prId, kind: 'review' },
    ]).returning();

    const baseFinding = {
      file: 'src/payment.ts', severity: 'WARNING', category: 'bug',
      title: 'Use payment status', rationale: 'The branch should check the payment status.', confidence: 0.9,
    };
    await db.insert(t.findings).values([
      { ...baseFinding, reviewId: review!.id, startLine: 8, endLine: 10, acceptedAt: new Date() },
      { ...baseFinding, reviewId: review!.id, startLine: 8, endLine: 8 },
      { ...baseFinding, reviewId: review!.id, startLine: 3, endLine: 4, dismissedAt: new Date() },
      { ...baseFinding, reviewId: otherReview!.id, startLine: 6, endLine: 6 },
    ]);

    const github = new MockGitHubClient({ detail: {
      additions: 21, deletions: 1, files_count: 2,
      files: [
        { path: 'pnpm-lock.yaml', additions: 10, deletions: 1, patch: null },
        { path: 'src/payment.ts', additions: 11, deletions: 0, patch: null },
      ],
    } });
    const getPullRequest = vi.spyOn(github, 'getPullRequest');
    const config = loadConfig({ ...process.env, NODE_ENV: 'test' });
    const app = await buildApp({ config, db, overrides: { github } });
    try {
      const url = `/pulls/${prId}/smart-diff`;
      const cold = await app.inject({ method: 'GET', url });
      expect(cold.statusCode).toBe(200);
      const body = SmartDiffResponse.parse(cold.json());
      expect(body).toEqual({
        groups: [
          { role: 'core', files: [{ path: 'src/payment.ts', additions: 11, deletions: 0, finding_lines: [3, 8] }] },
          { role: 'boilerplate', files: [{ path: 'pnpm-lock.yaml', additions: 10, deletions: 1, finding_lines: [] }] },
        ],
        split_suggestion: { too_big: false, total_lines: 22, proposed_splits: [] },
      });

      getPullRequest.mockRejectedValue(new Error('Offline'));
      const saved = await app.inject({ method: 'GET', url });
      expect(saved.statusCode).toBe(200);
      expect(saved.json()).toEqual(body);
      expect((await app.inject({ method: 'GET', url: `/pulls/${otherPrId}/smart-diff` })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/pulls/25/smart-diff' })).statusCode).toBe(422);
      expect(getPullRequest).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});

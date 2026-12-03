import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { MockGitHubClient } from '../src/adapters/mocks.js';
import * as tables from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const describeWithDocker = await dockerAvailable() ? describe : describe.skip;

describeWithDocker('DevDigest MCP API reads', () => {
  let pg: PgFixture;
  let workspaceId: string;
  let foreignWorkspaceId: string;

  beforeAll(async () => {
    pg = await startPg();
    ({ workspaceId } = await seed(pg.handle.db));
    const [foreign] = await pg.handle.db.insert(tables.workspaces)
      .values({ name: 'Other MCP workspace' }).returning();
    foreignWorkspaceId = foreign!.id;
  });

  afterAll(async () => {
    await pg?.stop();
  });

  function appWithGitHub(github = new MockGitHubClient()) {
    return buildApp({
      config: loadConfig({ ...process.env, NODE_ENV: 'test' }),
      db: pg.handle.db,
      overrides: { github },
    });
  }

  async function insertRepo(name: string, workspace = workspaceId) {
    const [repo] = await pg.handle.db.insert(tables.repos)
      .values({ workspaceId: workspace, owner: 'acme', name, fullName: `acme/${name}` }).returning();
    return repo!;
  }

  async function insertPull(repoId: string, number: number, workspace = workspaceId) {
    const [pull] = await pg.handle.db.insert(tables.pullRequests).values({
      workspaceId: workspace,
      repoId,
      number,
      title: 'Review the patch',
      author: 'contributor',
      branch: 'feature',
      base: 'main',
      headSha: 'abc123',
    }).returning();
    return pull!;
  }

  it('resolves a PR number inside its workspace and repository without a GitHub refresh', async () => {
    const repo = await insertRepo('mcp-number');
    const secondRepo = await insertRepo('mcp-number-second');
    const foreignRepo = await insertRepo('mcp-number-foreign', foreignWorkspaceId);
    const first = await insertPull(repo.id, 17);
    const second = await insertPull(secondRepo.id, 17);
    await insertPull(repo.id, 18, foreignWorkspaceId);
    await insertPull(foreignRepo.id, 17);
    const github = new MockGitHubClient();
    const list = vi.spyOn(github, 'listPullRequests');
    const detail = vi.spyOn(github, 'getPullRequest');
    const app = await appWithGitHub(github);

    try {
      const lookup = (repoId: string, number: number) =>
        app.inject({ url: `/repos/${repoId}/pulls/by-number/${number}` });

      const firstResult = await lookup(repo.id, 17);
      const secondResult = await lookup(secondRepo.id, 17);
      expect(firstResult.statusCode).toBe(200);
      expect(firstResult.json()).toEqual({ id: first.id });
      expect(secondResult.statusCode).toBe(200);
      expect(secondResult.json()).toEqual({ id: second.id });
      expect((await lookup(repo.id, 18)).statusCode).toBe(404);
      expect((await lookup(foreignRepo.id, 17)).statusCode).toBe(404);
      expect((await lookup(repo.id, 0)).statusCode).toBe(422);
      expect((await lookup(repo.id, 2147483648)).statusCode).toBe(422);
      expect(list).not.toHaveBeenCalled();
      expect(detail).not.toHaveBeenCalled();
      expect(await pg.handle.db.select().from(tables.pullRequests).where(eq(tables.pullRequests.repoId, secondRepo.id)))
        .toEqual([second]);
    } finally {
      await app.close();
    }
  });

  it('paginates the exact saved run by severity and ID and scopes individual details', async () => {
    const { db } = pg.handle;
    const repo = await insertRepo('mcp-pages');
    const { id: prId } = await insertPull(repo.id, 17);
    const { id: secondPrId } = await insertPull(repo.id, 18);
    const [run, rerun, foreignRun] = await db.insert(tables.agentRuns).values([
      { workspaceId, prId, status: 'done' },
      { workspaceId, prId, status: 'done' },
      { workspaceId: foreignWorkspaceId, prId, status: 'done' },
    ]).returning();
    const [review, rerunReview, foreignReview, wrongPrReview] = await db.insert(tables.reviews).values([
      { workspaceId, prId, runId: run!.id, kind: 'review', verdict: 'request_changes' },
      { workspaceId, prId, runId: rerun!.id, kind: 'review', verdict: 'comment' },
      { workspaceId: foreignWorkspaceId, prId, runId: run!.id, kind: 'review', verdict: 'approve' },
      { workspaceId, prId: secondPrId, runId: run!.id, kind: 'review', verdict: 'approve' },
    ]).returning();
    const finding = {
      file: 'src/feature.ts', title: 'Check the result', category: 'bug',
      rationale: 'The operation can fail.', suggestion: 'Check its return value.',
      confidence: 0.9, startLine: 10, endLine: 11,
    };
    const [warning, critical, warningTwo, _rerunFinding, foreignFinding, wrongPrFinding] =
      await db.insert(tables.findings).values([
        { ...finding, reviewId: review!.id, severity: 'WARNING' },
        { ...finding, reviewId: review!.id, severity: 'CRITICAL' },
        { ...finding, reviewId: review!.id, severity: 'WARNING' },
        { ...finding, reviewId: rerunReview!.id, severity: 'SUGGESTION' },
        { ...finding, reviewId: foreignReview!.id, severity: 'CRITICAL' },
        { ...finding, reviewId: wrongPrReview!.id, severity: 'CRITICAL' },
      ]).returning();
    const app = await appWithGitHub();
    const url = `/runs/${run!.id}/findings`;
    const counts = { critical: 1, warning: 2, suggestion: 0 };
    const warningIds = [warning!.id, warningTwo!.id].sort();

    try {
      const response = await app.inject({ url: `${url}?limit=2` });
      expect(response.statusCode).toBe(200);
      const first = response.json();
      expect(first).toMatchObject({
        run_id: run!.id,
        status: 'done',
        verdict: 'request_changes',
        counts,
        findings: [
          { id: critical!.id, severity: 'CRITICAL', file: finding.file, start_line: 10, end_line: 11 },
          { id: warningIds[0], severity: 'WARNING' },
        ],
      });
      expect(first.findings[0]).not.toHaveProperty('rationale');
      expect(first.next_cursor).toBe(first.findings[1].cursor);

      const continuation = await app.inject({ url: `${url}?cursor=${first.findings[0].cursor}` });
      expect(continuation.statusCode).toBe(200);
      expect(continuation.json()).toMatchObject({
        counts,
        findings: warningIds.map((id) => ({ id })),
      });
      expect(continuation.json()).not.toHaveProperty('next_cursor');

      const filtered = await app.inject({ url: `${url}?severity=WARNING&limit=1` });
      expect(filtered.statusCode).toBe(200);
      expect(filtered.json()).toMatchObject({ counts, findings: [{ id: warningIds[0] }] });
      expect((await app.inject({ url: `${url}?cursor=${filtered.json().next_cursor}` })).statusCode).toBe(422);
      expect((await app.inject({ url: `/runs/${rerun!.id}/findings?cursor=${first.next_cursor}` })).statusCode).toBe(422);

      const detail = await app.inject({ url: `${url}?finding_id=${warning!.id}` });
      expect(detail.statusCode).toBe(200);
      expect(detail.json()).toMatchObject({
        findings: [{ id: warning!.id, rationale: finding.rationale, suggestion: finding.suggestion }],
      });
      expect(detail.json().findings[0]).not.toHaveProperty('cursor');
      expect((await app.inject({ url: `${url}?finding_id=${warning!.id}&limit=1` })).statusCode).toBe(422);
      expect((await app.inject({ url: `${url}?finding_id=${foreignFinding!.id}` })).statusCode).toBe(404);
      expect((await app.inject({ url: `${url}?finding_id=${wrongPrFinding!.id}` })).statusCode).toBe(404);
      expect((await app.inject({ url: `/runs/${foreignRun!.id}/findings` })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('distinguishes run statuses, an empty successful review, and missing results', async () => {
    const { db } = pg.handle;
    const repo = await insertRepo('mcp-status');
    const { id: prId } = await insertPull(repo.id, 17);
    const app = await appWithGitHub();
    const runs = await db.insert(tables.agentRuns).values([
      { workspaceId, prId, status: 'running' },
      { workspaceId, prId, status: 'failed', error: 'internal upstream error' },
      { workspaceId, prId, status: 'cancelled' },
      { workspaceId, prId, status: 'done' },
    ]).returning();
    const completedRun = runs[3]!;
    const [review] = await db.insert(tables.reviews).values({
      workspaceId, prId, runId: completedRun.id, kind: 'review',
    }).returning();
    try {
      for (const run of runs.slice(0, 3)) {
        const response = await app.inject({ url: `/runs/${run.id}/findings` });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ run_id: run.id, status: run.status });
      }
      const url = `/runs/${completedRun.id}/findings`;
      const completed = await app.inject({ url });
      expect(completed.statusCode).toBe(200);
      expect(completed.json()).toEqual({
        run_id: completedRun.id,
        status: 'done',
        verdict: null,
        counts: { critical: 0, warning: 0, suggestion: 0 },
        findings: [],
      });
      await db.insert(tables.runTraces).values({
        runId: completedRun.id,
        trace: {
          stats: { tokens_in: 100, tokens_out: 20 },
          log: [
            { msg: 'Model attempt usage', usage: { attempt_id: '1', cost_usd: 0.01 } },
            { msg: 'Model attempt usage', usage: { attempt_id: '1', cost_usd: 0.01 } },
          ],
        },
      });
      const legacyUsage = (await app.inject({ url })).json().usage;
      expect(legacyUsage).toMatchObject({ partial: true, review: { requests: 1, tokens_in: 100, tokens_out: 20 } });
      await db.delete(tables.reviews).where(eq(tables.reviews.id, review!.id));
      const missing = await app.inject({ url });
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toMatchObject({ error: { code: 'results_unavailable' } });
    } finally {
      await app.close();
    }
  });
});

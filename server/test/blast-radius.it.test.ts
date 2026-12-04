import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { BlastRadiusResponse } from '@devdigest/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MockGitClient, MockGitHubClient } from '../src/adapters/mocks.js';
import { buildApp } from '../src/app.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { RESYNC_JOB_KIND } from '../src/modules/repo-intel/constants.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const describeWithDocker = await dockerAvailable() ? describe : describe.skip;

describeWithDocker('GET /pulls/:id/blast', () => {
  let pg: PgFixture;
  let clone: string;

  beforeAll(async () => {
    pg = await startPg();
    clone = await mkdtemp(join(tmpdir(), 'devdigest-blast-'));
  });

  afterAll(async () => {
    if (clone) await rm(clone, { recursive: true, force: true });
    await pg?.stop();
  });

  it('serves real indexed callers and file facts without rebuilding, within the workspace', async () => {
    const { db } = pg.handle;
    const { workspaceId } = await seed(db);
    const indexedSha = 'a'.repeat(40);
    const headSha = 'b'.repeat(40);
    await mkdir(join(clone, 'src'));
    await Promise.all([
      writeFile(join(clone, 'src/shared.ts'), 'export function shared() { return 1; }\n'),
      writeFile(join(clone, 'src/routes.ts'), [
        "import { shared } from './shared.js';",
        'export function register(app: any) {',
        "  app.get('/items', () => shared());",
        '}',
      ].join('\n')),
      writeFile(join(clone, 'src/jobs.ts'), [
        "import { shared } from './shared';",
        'export function register(cron: any) {',
        "  cron.schedule('0 1 * * *', () => shared());",
        '}',
      ].join('\n')),
    ]);

    const [repo] = await db.insert(t.repos).values({
      workspaceId, owner: 'test', name: 'blast', fullName: 'test/blast', clonePath: clone,
    }).returning();
    const [otherWorkspace] = await db.insert(t.workspaces).values({ name: 'Other workspace' }).returning();
    const [otherRepo] = await db.insert(t.repos).values({
      workspaceId: otherWorkspace!.id, owner: 'test', name: 'foreign', fullName: 'test/foreign',
    }).returning();
    const pull = { workspaceId, repoId: repo!.id, title: 'Edit shared helper', author: 'developer', branch: 'head',
      base: 'main', headSha, filesCount: 1, status: 'open' };
    const [saved, cold, crossLinked] = await db.insert(t.pullRequests).values([
      { ...pull, number: 20 },
      { ...pull, number: 21 },
      { ...pull, number: 22, repoId: otherRepo!.id },
    ]).returning();
    await db.insert(t.prFiles).values({ prId: saved!.id, path: 'src/shared.ts' });
    await db.insert(t.prCommits).values({ prId: saved!.id, sha: headSha, message: 'Edit helper', author: 'developer' });
    const [interrupted] = await db.insert(t.jobs).values({
      workspaceId, kind: RESYNC_JOB_KIND, payload: { repoId: repo!.id }, status: 'running', startedAt: new Date(0),
    }).returning();

    const github = new MockGitHubClient({ detail: {
      head_sha: headSha, files_count: 2,
      files: [{ path: 'src/shared.ts', additions: 1, deletions: 0, patch: null }],
    } });
    const git = new MockGitClient({ head: indexedSha });
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'true' });
    const app = await buildApp({ config, db, overrides: { github, git } });
    try {
      const [recovered] = await db.select().from(t.jobs).where(eq(t.jobs.id, interrupted!.id));
      expect(recovered).toMatchObject({ status: 'failed', finishedAt: expect.any(Date) });
      const getPullRequest = vi.spyOn(github, 'getPullRequest');
      const buildEdges = vi.spyOn(app.container.depgraph, 'buildEdges');
      const getModel = vi.spyOn(app.container, 'llm');
      const enqueue = vi.spyOn(app.container.jobs, 'enqueue');
      await expect(app.container.repoIntel.indexRepo(repo!.id)).resolves.toMatchObject({ status: 'full' });
      expect(buildEdges).toHaveBeenCalledOnce();

      const transaction = vi.spyOn(db, 'transaction');
      const url = `/pulls/${saved!.id}/blast`;
      const response = await app.inject({ url });
      expect(transaction).toHaveBeenCalledOnce();
      expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'repeatable read', accessMode: 'read only',
      });
      expect(response.statusCode).toBe(200);
      const map = BlastRadiusResponse.parse(response.json());
      expect(map).toMatchObject({
        indexed_sha: indexedSha, index_status: 'full', degraded: false, reason: null, pr_files_complete: true,
        counts: { symbols: 1, callers: 2, endpoints: 1, crons: 1 },
        caller_file_facts: expect.arrayContaining([
          { file: 'src/jobs.ts', endpoints: [], crons: ['0 1 * * *'] },
          { file: 'src/routes.ts', endpoints: ['GET /items'], crons: [] },
        ]),
        downstream: [{
          symbol: 'shared', symbol_file: 'src/shared.ts',
          callers: [
            { name: 'register', file: 'src/jobs.ts', line: 3 },
            { name: 'register', file: 'src/routes.ts', line: 3 },
          ],
          endpoints_affected: ['GET /items'], crons_affected: ['0 1 * * *'],
        }],
      });
      expect(getPullRequest).not.toHaveBeenCalled();

      transaction.mockClear();
      const coldResponse = await app.inject({ url: `/pulls/${cold!.id}/blast` });
      expect(transaction).toHaveBeenCalledTimes(2);
      expect(coldResponse.statusCode).toBe(200);
      expect(coldResponse.json()).toEqual({ ...map, pr_files_complete: false });
      expect(getPullRequest).toHaveBeenCalledOnce();
      expect(getPullRequest).toHaveBeenCalledWith({ owner: 'test', name: 'blast' }, cold!.number);
      expect(await db.select().from(t.prFiles).where(eq(t.prFiles.prId, cold!.id))).toEqual([]);

      const readBlast = vi.spyOn(app.container.repoIntel, 'getBlastRadius').mockImplementationOnce(async (_repoId, _files, tx) => {
        if (!tx) throw new Error('Missing caller-owned transaction');
        await tx.execute(sql`select 1 / 0`);
        throw new Error('Expected PostgreSQL to reject the index read');
      });
      const failedRead = await app.inject({ url });
      expect(readBlast.mock.calls[0]?.[2]).toBeDefined();
      expect(failedRead.statusCode).toBe(200);
      expect(failedRead.json()).toMatchObject({ reason: 'index_failed', pr_files_complete: true, downstream: [] });

      const [active] = await db.insert(t.jobs).values({
        workspaceId, kind: RESYNC_JOB_KIND, payload: { repoId: repo!.id }, status: 'running', startedAt: new Date(),
      }).returning();
      const during = await app.inject({ url });
      expect(during.statusCode).toBe(200);
      expect(during.json()).toMatchObject({ degraded: true, reason: 'index_partial', indexed_sha: null, downstream: [] });
      expect((await app.inject({ url: `/repos/${repo!.id}/index-state` })).json()).toMatchObject({ publishing: true });
      await db.update(t.jobs).set({ status: 'failed', finishedAt: new Date() }).where(eq(t.jobs.id, active!.id));
      expect((await app.inject({ url })).json()).toMatchObject({
        degraded: true, reason: 'index_failed', indexed_sha: null, downstream: [],
      });
      await db.delete(t.jobs).where(eq(t.jobs.id, active!.id));
      expect((await app.inject({ url })).json()).toEqual(map);

      expect((await app.inject({ url: `/pulls/${crossLinked!.id}/blast` })).statusCode).toBe(404);
      expect((await app.inject({ url: `/repos/${otherRepo!.id}/index-state` })).statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url: `/repos/${otherRepo!.id}/resync` })).statusCode).toBe(404);
      expect(buildEdges).toHaveBeenCalledOnce();
      expect(getModel).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});

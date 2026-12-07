import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockGitClient, MockLLMProvider } from '../src/adapters/mocks.js';
import { buildApp } from '../src/app.js';
import { jobs, repoIndexState, repos, workspaceMembers, workspaces } from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { ONBOARDING_JOB_KIND, type OnboardingTarget } from '../src/modules/onboarding/attempt.js';
import { OnboardingPersistence } from '../src/modules/onboarding/persistence.js';
import { INDEXER_VERSION } from '../src/modules/repo-intel/constants.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const describeWithDocker = await dockerAvailable() ? describe : describe.skip;

describeWithDocker('onboarding attempt persistence', () => {
  let pg: PgFixture;
  beforeAll(async () => { pg = await startPg(); });
  afterAll(async () => { await pg?.stop(); });

  it('coalesces requests and keeps the published tour through expiry and late completion', async () => {
    const { db } = pg.handle;
    const { workspaceId, userId } = await seed(db);
    const [repo] = await db.insert(repos).values({
      workspaceId, owner: 'test', name: 'tour', fullName: 'test/tour',
    }).returning();
    const store = new OnboardingPersistence(db);
    const target: OnboardingTarget = {
      repoId: repo!.id, workspaceId, branch: 'main', revision: 'a'.repeat(40),
      indexedFiles: 2, partial: false, model: { provider: 'openrouter', model: 'example' },
    };
    await expect(store.read(workspaceId, userId, target.repoId)).resolves.toMatchObject({ saved: null, attempt: null });
    const requests = await Promise.all([store.enqueue(target, userId, target), store.enqueue(target, userId, target)]);
    expect(requests.filter((request) => request?.job)).toHaveLength(1);
    expect(requests[0]?.attempt.id).toBe(requests[1]?.attempt.id);
    const job = (requests[0]?.job ?? requests[1]?.job)!;
    expect(await store.claim(job)).toBeGreaterThan(0);
    expect(await store.claim(job)).toBeUndefined();
    const tour = {
      version: 1 as const, branch: 'main', revision: target.revision, indexed_files: 2, partial: false,
      sections: {
        architecture: { overview: 'Example', diagram: null },
        critical_paths: [], setup: [], reading_path: [], first_tasks: [],
      },
      notices: {},
    };
    expect(await store.publish(job, tour)).toBe(true);
    await expect(store.read(workspaceId, userId, target.repoId)).resolves.toMatchObject({
      attempt: { id: job.id, status: 'done' }, saved: { json: tour },
    });

    const expired = (await store.enqueue(target, userId, target))?.job!;
    expect(await store.claim(expired)).toBeGreaterThan(0);
    await store.recoverExpired();
    expect((await store.read(workspaceId, userId, target.repoId))?.attempt?.status).toBe('running');
    await db.update(jobs).set({ startedAt: new Date(0) }).where(eq(jobs.id, expired.id));
    expect(await store.publish(expired, tour)).toBe(false);
    await store.recoverExpired();
    await expect(store.read(workspaceId, userId, target.repoId)).resolves.toMatchObject({
      attempt: { id: expired.id, status: 'failed' }, saved: { json: tour },
    });

    const [queued] = await db.insert(jobs).values({
      kind: ONBOARDING_JOB_KIND, workspaceId, payload: target, scheduledAt: new Date(0),
    }).returning({ id: jobs.id });
    expect(await store.claim({ ...target, id: queued!.id })).toBeUndefined();
    await store.recoverExpired();
    expect((await db.select().from(jobs).where(eq(jobs.id, queued!.id)))[0]?.status).toBe('failed');
  });

  it('generates only from a POST against the published default branch and retains the tour after failure', async () => {
    const { db } = pg.handle;
    const { workspaceId } = await seed(db);
    const revision = 'b'.repeat(40);
    const [repo] = await db.insert(repos).values({
      workspaceId, owner: 'test', name: 'generate', fullName: 'test/generate', clonePath: '/mock/clones/test/generate',
    }).returning();
    await db.insert(repoIndexState).values({
      repoId: repo!.id, lastIndexedSha: revision, indexerVersion: INDEXER_VERSION, status: 'partial', filesIndexed: 1,
    });
    let readable = true;
    let releaseDiscovery = () => {};
    const discovery = new Promise<void>((resolve) => { releaseDiscovery = resolve; });
    const git = Object.assign(new MockGitClient({ head: revision }), {
      listTourPaths: async () => {
        await discovery;
        if (!readable) throw new Error('revision unavailable');
        return ['README.md'];
      },
      readTourFile: async () => ({ status: 'found', content: '# Tour\n```bash\npnpm dev\n```\n' }),
    });
    const model = new MockLLMProvider('openrouter', { structured: {
      section_order: ['architecture', 'critical_paths', 'setup', 'reading_path', 'first_tasks'],
      architecture: { overview: 'Example project', files: ['f1'] },
      critical_paths: [], setup: [{ command: 'c1', description: 'Start locally' }], reading_path: [], first_tasks: [],
    } });
    const config = loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'true' });
    const configuredModel = new MockLLMProvider('openai', { structured: {
      section_order: ['architecture', 'critical_paths', 'setup', 'reading_path', 'first_tasks'],
      architecture: { overview: 'Regenerated project overview', files: ['f1'] },
      critical_paths: [], setup: [], reading_path: [], first_tasks: [],
    } });
    const app = await buildApp({ config, db, overrides: { git, llm: { openrouter: model, openai: configuredModel } } });
    const url = `/repos/${repo!.id}/onboarding`;
    const generate = () => app.inject({ method: 'POST', url: `${url}/generate` });
    try {
      expect((await app.inject({ url })).json()).toMatchObject({ readiness: 'partial', saved: null });
      expect(model.calls).toHaveLength(0);
      const [started, duplicate] = await Promise.all([generate(), generate()]);
      expect([started.statusCode, duplicate.statusCode]).toEqual([202, 202]);
      expect(started.json().id).toBe(duplicate.json().id);
      expect(model.calls).toHaveLength(0);
      releaseDiscovery();
      await app.container.jobs.onIdle();
      const first = (await app.inject({ url })).json();
      expect(first).toMatchObject({
        attempt: { status: 'done' },
        saved: { status: 'ready', tour: { revision, partial: true, sections: { setup: [{ command: 'pnpm dev' }] } } },
      });
      expect(model.calls).toHaveLength(1);

      const [foreignWorkspace] = await db.insert(workspaces).values({ name: 'Foreign onboarding workspace' }).returning();
      const [foreignRepo] = await db.insert(repos).values({
        workspaceId: foreignWorkspace!.id, owner: 'test', name: 'foreign', fullName: 'test/foreign',
      }).returning();
      const foreignUrl = `/repos/${foreignRepo!.id}/onboarding`;
      expect((await app.inject({ url: foreignUrl })).statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url: `${foreignUrl}/generate` })).statusCode).toBe(404);
      expect(model.calls).toHaveLength(1);

      readable = false;
      expect((await generate()).statusCode).toBe(202);
      await app.container.jobs.onIdle();
      expect((await app.inject({ url })).json()).toMatchObject({ attempt: { status: 'failed' }, saved: first.saved });
      expect(model.calls).toHaveLength(1);

      readable = true;
      const update = await app.inject({
        method: 'PUT', url: '/settings',
        payload: { feature_models: { onboarding: { provider: 'openai', model: 'onboarding-override' } } },
      });
      expect(update.statusCode).toBe(200);
      expect((await generate()).statusCode).toBe(202);
      await app.container.jobs.onIdle();
      expect(configuredModel.calls).toMatchObject([{ method: 'completeStructured', req: { model: 'onboarding-override' } }]);
      expect((await app.inject({ url })).json()).toMatchObject({
        attempt: { status: 'done' },
        saved: { status: 'ready', tour: { sections: { architecture: { overview: 'Regenerated project overview' } } } },
      });

      await db.update(repoIndexState).set({ lastIndexedSha: 'c'.repeat(40) }).where(eq(repoIndexState.repoId, repo!.id));
      expect((await generate()).statusCode).toBe(409);

      await db.update(workspaceMembers).set({ role: 'viewer' }).where(eq(workspaceMembers.workspaceId, workspaceId));
      expect((await app.inject({ url })).statusCode).toBe(200);
      expect((await generate()).statusCode).toBe(403);
    } finally {
      releaseDiscovery();
      await app.container.jobs.onIdle();
      await app.close();
    }
  });
});


import { and, eq } from 'drizzle-orm';
import { PrBriefResponse } from '@devdigest/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MockGitClient, MockLLMProvider, MockSecretsProvider } from '../src/adapters/mocks.js';
import { buildApp } from '../src/app.js';
import * as t from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { savePullSnapshot } from '../src/modules/pulls/snapshot.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const describeWithDocker = await dockerAvailable() ? describe : describe.skip;
const sha = (char: string) => char.repeat(40);
const idempotentResult = { summary: 'Explain the change', risks: [], review_focus: [{ file: 'src/main.ts', line: 12, reason: 'Entry point' }] };

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describeWithDocker('PR Brief with PostgreSQL', () => {
  let pg: PgFixture;

  beforeAll(async () => { pg = await startPg(); });
  afterAll(async () => { await pg?.stop(); });

  it('isolates reads and dispatch, joins attempts, and guards refresh publication by both revisions', async () => {
    const { db } = pg.handle;
    const { workspaceId, userId } = await seed(db);
    const [repo] = await db.select().from(t.repos).where(eq(t.repos.workspaceId, workspaceId));
    expect(repo).toBeDefined();
    const [other] = await db.insert(t.workspaces).values({ name: 'Brief isolation' }).returning();
    const [foreign] = await db.insert(t.repos).values({
      workspaceId: other!.id, owner: 'other', name: 'private', fullName: 'other/private',
    }).returning();
    const values = {
      workspaceId, repoId: repo!.id, title: 'Add entry point', base: 'main', branch: 'feature', author: 'reviewer',
      baseSha: sha('a'), headSha: sha('b'), status: 'open',
    };
    const [pull, outside, crossLinked, noBase] = await db.insert(t.pullRequests).values([
      { ...values, number: 900 },
      { ...values, number: 901, workspaceId: other!.id, repoId: foreign!.id },
      { ...values, number: 902, repoId: foreign!.id },
      { ...values, number: 903, baseSha: null },
    ]).returning();
    const url = '/pulls/' + pull!.id + '/brief';
    await db.insert(t.prBrief).values({ prId: pull!.id, json: { risks: { risks: [] } } });
    await db.insert(t.settings).values({
      workspaceId, userId, key: 'feature_models', value: { risk_brief: { provider: 'openai', model: 'gpt-4.1' } },
    }).onConflictDoUpdate({
      target: [t.settings.workspaceId, t.settings.userId, t.settings.key],
      set: { value: { risk_brief: { provider: 'openai', model: 'gpt-4.1' } } },
    });
    const captureFiles = async (base: string, head: string) => {
      await savePullSnapshot(db, workspaceId, pull!.id, {
        number: 900, title: values.title, author: values.author, branch: values.branch, base: values.base,
        base_sha: base, head_sha: head, additions: 1, deletions: 0, files_count: 1, status: 'open', commits: [],
        files: [{ path: 'src/main.ts', additions: 1, deletions: 0, patch: '@@ -11 +11,2 @@\n old\n+new' }],
      });
    };
    await captureFiles(values.baseSha, values.headSha);

    const git = new MockGitClient({ files: {
      'docs/shared.md': 'Shared context',
      'docs/second.md': 'More context',
      'docs/disabled.md': 'Disabled context',
    } });
    await db.update(t.repos).set({ clonePath: git.clonePathFor(repo!) }).where(eq(t.repos.id, repo!.id));
    const reader = vi.spyOn(git, 'readSourceAt');
    const agent = { workspaceId, provider: 'openai', model: 'gpt-4.1', systemPrompt: 'Review' } as const;
    const [one, two, disabled] = await db.insert(t.agents).values([
      { ...agent, name: 'Brief reviewer one' },
      { ...agent, name: 'Brief reviewer two' },
      { ...agent, name: 'Inactive reviewer', enabled: false },
    ]).returning();
    const [skill] = await db.insert(t.skills).values({
      workspaceId, name: 'Brief skill', description: '', type: 'custom', source: 'manual', body: 'Guidance',
    }).returning();
    const project = { workspaceId, repoId: repo!.id };
    await db.insert(t.agentSkills).values({ agentId: two!.id, skillId: skill!.id, order: 0 });
    await db.insert(t.projectAgentContext).values([
      { ...project, agentId: one!.id, paths: ['docs/shared.md'] },
      { ...project, agentId: two!.id, paths: ['docs/second.md'] },
      { ...project, agentId: disabled!.id, paths: ['docs/disabled.md'] },
    ]);
    await db.insert(t.projectSkillContext).values({ ...project, skillId: skill!.id, paths: ['docs/shared.md'] });

    const provider = new MockLLMProvider('openai', { structured: idempotentResult });
    const execute = provider.completeStructured.bind(provider);
    const call = vi.spyOn(provider, 'completeStructured');
    const app = await buildApp({
      db, config: loadConfig({ ...process.env, NODE_ENV: 'test', REPO_INTEL_ENABLED: 'false' }),
      overrides: { git, secrets: new MockSecretsProvider(), llm: { openai: provider } },
    });
    const read = async () => {
      const response = await app.inject({ url });
      expect(response.statusCode).toBe(200);
      return PrBriefResponse.parse(response.json());
    };
    const start = async () => expect((await app.inject({ method: 'POST', url })).statusCode).toBe(202);
    try {
      for (const denied of [outside, crossLinked]) {
        const path = '/pulls/' + denied!.id + '/brief';
        expect((await app.inject({ url: path })).statusCode).toBe(404);
        expect((await app.inject({ method: 'POST', url: path })).statusCode).toBe(404);
      }
      expect((await app.inject({ method: 'POST', url: '/pulls/' + noBase!.id + '/brief' })).statusCode).toBe(409);
      expect(await read()).toMatchObject({ brief: null, generation: { status: 'idle' } });
      expect(call).not.toHaveBeenCalled();
      expect(reader).not.toHaveBeenCalled();

      const release = deferred();
      call.mockImplementationOnce(async (request) => { await release.promise; return execute(request); });
      await Promise.all([start(), start()]);
      expect(await read()).toMatchObject({ brief: null, generation: { status: 'pending' } });
      await vi.waitFor(() => expect(call).toHaveBeenCalledOnce());
      expect(call).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-4.1', maxRetries: 0, transportRetries: 0 }));
      const request = call.mock.calls[0]![0];
      expect(JSON.parse(request.messages[1]!.content).documents).toEqual([
        { path: 'docs/second.md', excerpt: 'More context' },
        { path: 'docs/shared.md', excerpt: 'Shared context' },
      ]);
      expect(reader.mock.calls.map(([, revision, path]) => [revision, path])).toEqual([
        [values.baseSha, 'docs/second.md'], [values.baseSha, 'docs/shared.md'],
      ]);
      release.resolve();
      const racing = await read();
      if (racing.generation.status === 'idle') expect(racing.brief?.summary).toBe(idempotentResult.summary);
      await vi.waitFor(async () => expect(await read()).toMatchObject({
        generation: { status: 'idle' }, brief: {
          base_sha: values.baseSha, head_sha: values.headSha, summary: idempotentResult.summary,
          review_focus: [{ file: 'src/main.ts', line: 12, side: 'RIGHT' }],
          evidence: { intent: 'missing', blast: 'missing' },
        },
      }));
      const saved = (await read()).brief;
      expect(saved?.attribution).toEqual([{
        type: 'Docs', agents: expect.arrayContaining([
          { id: one!.id, name: one!.name }, { id: two!.id, name: two!.name },
        ]),
      }]);
      expect(saved?.attribution[0]?.agents).toHaveLength(2);
      expect(call).toHaveBeenCalledOnce();

      await db.update(t.pullRequests).set({ body: 'Updated description at the same revision' })
        .where(eq(t.pullRequests.id, pull!.id));
      await db.update(t.projectAgentContext).set({ paths: [] }).where(eq(t.projectAgentContext.agentId, two!.id));
      await db.update(t.settings).set({ value: { risk_brief: { provider: 'openai', model: 'gpt-4.1-mini' } } })
        .where(and(eq(t.settings.workspaceId, workspaceId), eq(t.settings.key, 'feature_models')));
      expect((await read()).brief).toEqual(saved);
      expect(call).toHaveBeenCalledOnce();
      call.mockRejectedValueOnce(new Error('Provider unavailable'));
      await start();
      await vi.waitFor(async () => expect(await read()).toMatchObject({
        brief: saved, generation: { status: 'failed', error: 'generation_failed' },
      }));
      const refresh = call.mock.calls[1]![0];
      expect(refresh.model).toBe('gpt-4.1-mini');
      expect(JSON.parse(refresh.messages[1]!.content)).toMatchObject({
        description: { body: 'Updated description at the same revision' },
        documents: [{ path: 'docs/shared.md', excerpt: 'Shared context' }],
      });

      const change = async (column: 'baseSha' | 'headSha', nextSha: string) => {
        const delayed = deferred();
        const started = deferred();
        const finished = deferred();
        call.mockImplementationOnce(async (request) => {
          started.resolve();
          await delayed.promise;
          const result = await execute(request);
          finished.resolve();
          return result;
        });
        await start();
        await started.promise;
        await db.update(t.pullRequests).set({ [column]: nextSha }).where(and(
          eq(t.pullRequests.workspaceId, workspaceId), eq(t.pullRequests.id, pull!.id),
        ));
        delayed.resolve();
        await finished.promise;
        await vi.waitFor(async () => expect(await read()).toMatchObject({
          brief: saved, generation: { status: 'failed', error: 'revision_changed' },
        }));
      };
      await change('baseSha', sha('c'));
      await captureFiles(sha('c'), values.headSha);
      await change('headSha', sha('d'));

      // A changed parent revision does not confer provenance on its older file rows.
      await start();
      await vi.waitFor(async () => expect(await read()).toMatchObject({
        generation: { status: 'idle' }, brief: {
          base_sha: sha('c'), head_sha: sha('d'), review_focus: [], evidence: { files: 'partial' },
        },
      }));

      const firstRevision = deferred();
      const secondRevision = deferred();
      const oldDispatched = deferred();
      const newDispatched = deferred();
      call.mockImplementationOnce(async (request) => {
        oldDispatched.resolve();
        await firstRevision.promise;
        return execute(request);
      }).mockImplementationOnce(async (request) => {
        newDispatched.resolve();
        await secondRevision.promise;
        return execute(request);
      });
      const setBase = (baseSha: string) => db.update(t.pullRequests).set({ baseSha })
        .where(eq(t.pullRequests.id, pull!.id));
      try {
        await start();
        await oldDispatched.promise;
        await setBase(sha('e'));
        await start();
        await newDispatched.promise;
        await setBase(sha('c'));
        const overlap = await app.inject({ method: 'POST', url });
        expect(overlap.statusCode).toBe(409);
        expect(overlap.json()).toMatchObject({ error: { code: 'brief_revision_busy' } });
      } finally {
        firstRevision.resolve();
        secondRevision.resolve();
      }
    } finally {
      await app.close();
    }
  });
});

import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { L06ExperimentView, L06Settings, L06SettingsView, ModelInfo, StructuredRequest } from '@devdigest/shared';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.js';
import { MockAuthProvider, MockLLMProvider, MockSecretsProvider } from '../src/adapters/mocks.js';
import { workspaceMembers, workspaces } from '../src/db/schema.js';
import { seed } from '../src/db/seed.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const integration = await dockerAvailable() ? describe : describe.skip;
const model = { provider: 'openai', id: 'example-l06', structuredOutput: true, contextLength: 64_000,
  pricing: { promptPerM: 0, completionPerM: 0.625 } } satisfies ModelInfo;
const choice = { provider: model.provider, model: model.id };
const structured = { verdict: 'approve', summary: 'No findings', score: 100, findings: [] };

integration('live L06 settings and shared reservation ledger', () => {
  let pg: PgFixture;
  let identity: Awaited<ReturnType<typeof seed>>;
  let app: FastifyInstance;
  const cleanProvider = () => new MockLLMProvider('openai', { models: [model], structured });

  beforeAll(async () => {
    pg = await startPg();
    identity = await seed(pg.handle.db);
  });
  afterEach(async () => { await app?.container.jobs.onIdle(); await app?.close(); });
  afterAll(async () => { await pg?.stop(); });

  async function connect(provider = cleanProvider(), workspaceId = identity.workspaceId) {
    app = await buildApp({ db: pg.handle.db, config: loadConfig({ ...process.env, NODE_ENV: 'test' }), overrides: {
      llm: { openai: provider }, secrets: new MockSecretsProvider(),
      auth: new MockAuthProvider({ id: identity.userId, email: 'you@local', name: 'You' }, { id: workspaceId, name: 'Test Workspace' }),
    } });
    return app;
  }

  async function save(settings: L06Settings, status = 200) {
    const response = await app.inject({ method: 'PUT', url: '/settings/l06', payload: settings });
    expect(response.statusCode, response.body).toBe(status);
  }

  async function start(sets = 1, requestId = randomUUID(), status = 202) {
    const response = await app.inject({ method: 'POST', url: '/eval/l06', payload: { requestId, sets } });
    expect(response.statusCode, response.body).toBe(status);
    return response.json<L06ExperimentView>().experiment;
  }

  async function latest() {
    const response = await app.inject({ url: '/eval/l06' });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<L06ExperimentView>().experiment;
  }

  async function settings() {
    const response = await app.inject({ url: '/settings/l06' });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<L06SettingsView>();
  }

  it('loads workspace defaults, validates settings, and denies writes to a viewer in another workspace', async () => {
    await connect();
    expect(await settings()).toEqual({ settings: { model: null, maxCostUsd: 1, maxRequests: 10 }, canEdit: true });
    await save({ model: choice, maxCostUsd: 0.005, maxRequests: 1 }, 422);
    await save({ model: { ...choice, model: 'missing' }, maxCostUsd: 1, maxRequests: 10 }, 422);
    await save({ model: choice, maxCostUsd: 0.21, maxRequests: 3 });
    expect((await settings()).settings).toEqual({ model: choice, maxCostUsd: 0.21, maxRequests: 3 });
    await app.close();

    const [other] = await pg.handle.db.insert(workspaces).values({ name: 'Viewer Workspace' }).returning();
    await pg.handle.db.insert(workspaceMembers).values({ workspaceId: other!.id, userId: identity.userId, role: 'viewer' });
    await connect(cleanProvider(), other!.id);
    expect(await settings()).toEqual({ settings: { model: null, maxCostUsd: 1, maxRequests: 10 }, canEdit: false });
    expect(await latest()).toBeNull();
    await save({ model: choice, maxCostUsd: 1, maxRequests: 3 }, 403);
    await start(1, randomUUID(), 403);
  });

  it('pins the model and both limits, fences parallel submissions, and distinguishes an inconclusive result', async () => {
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    class BlockedProvider extends MockLLMProvider {
      private first = true;
      override async completeStructured<T>(request: StructuredRequest<T>) {
        const result = await super.completeStructured(request);
        if (this.first) {
          this.first = false;
          reached.resolve();
          await release.promise;
        }
        return result;
      }
    }
    const provider = new BlockedProvider('openai', { models: [model], structured });
    await connect(provider);
    const original = { model: choice, maxCostUsd: 1, maxRequests: 3 };
    await save(original);
    const requestId = randomUUID();
    const first = await start(1, requestId);
    try {
      await reached.promise;
      expect((await latest())?.attempts[0]).toMatchObject({ state: 'reserved', boundUsd: 0.00512 });
      expect((await start(1, requestId))?.id).toBe(first?.id);
      await start(1, randomUUID(), 409);
      await save({ model: null, maxCostUsd: 0.01, maxRequests: 1 });
    } finally {
      release.resolve();
    }
    await app.container.jobs.onIdle();
    const done = await latest();
    expect(done).toMatchObject({ settings: original, status: 'inconclusive', results: [
      { condition: 'baseline' }, { condition: 'modified' }, { condition: 'poor' },
    ] });
    expect(done?.attempts.map(({ state, dispatched }) => [state, dispatched])).toEqual(Array(3).fill(['charged', true]));
    expect(provider.calls.filter((call) => call.method === 'completeStructured').map(({ req }) => req)).toMatchObject(
      Array(3).fill({ model: model.id, maxRetries: 0, transportRetries: 0 }),
    );
  });

  it.each([
    [1, 1, 1, 'request limit'],
    [10, 0.01, 1, 'spend limit'],
    [5, 1, 2, 'complete repeat'],
  ] as const)('retains partial evidence for request cap %i, USD cap %d and %i planned sets', async (maxRequests, maxCostUsd, sets, reason) => {
    const provider = cleanProvider();
    await connect(provider);
    await save({ model: choice, maxRequests, maxCostUsd });
    await start(sets);
    await app.container.jobs.onIdle();
    const result = await latest();
    const retained = sets > 1 ? 3 : 1;
    expect(result).toMatchObject({ status: 'stopped', reason: expect.stringContaining(reason) });
    expect(result?.results).toHaveLength(retained);
    expect(provider.calls.filter((call) => call.method === 'completeStructured')).toHaveLength(retained);
  });

  it('preserves a dispatched timeout as an uncertain charge and stops further dispatch', async () => {
    const reached = Promise.withResolvers<{ dispatchAgain: () => void; reportLateCharge: () => void }>();
    class TimedOutProvider extends MockLLMProvider {
      override async completeStructured<T>(request: StructuredRequest<T>): Promise<never> {
        request.onAttemptDispatch?.();
        // Only fake the timers once the database reservation and catalog request have finished.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        reached.resolve({
          dispatchAgain: () => request.onAttemptDispatch?.(),
          reportLateCharge: () => request.onAttemptUsage?.({ outcome: 'succeeded', costSource: 'provider', costUsd: 0.001 }),
        });
        return new Promise(() => {});
      }
    }
    await connect(new TimedOutProvider('openai', { models: [model], structured }));
    await save({ model: choice, maxRequests: 10, maxCostUsd: 1 });
    await start();
    const { dispatchAgain, reportLateCharge } = await reached.promise;
    try {
      await vi.advanceTimersByTimeAsync(60_000);
    } finally {
      vi.useRealTimers();
    }
    await app.container.jobs.onIdle();
    expect(dispatchAgain).toThrow('Provider attempt allowance exhausted');
    reportLateCharge();
    expect(await latest()).toMatchObject({ status: 'stopped', reason: 'The live provider request timed out.', results: [], attempts: [
      { condition: 'baseline', state: 'uncertain', dispatched: true, costUsd: null, boundUsd: 0.00512 },
    ] });
  });

  it.each([true, false])('blocks an unpriced or unavailable model before inference (available %s)', async (available) => {
    let discovered: ModelInfo[] = [model];
    class ChangingCatalog extends MockLLMProvider {
      override async listModels(): Promise<ModelInfo[]> { return discovered; }
    }
    const provider = new ChangingCatalog('openai', { structured });
    await connect(provider);
    await save({ model: choice, maxRequests: 10, maxCostUsd: 1 });
    discovered = available ? [{ ...model, pricing: undefined }] : [];
    await start();
    await app.container.jobs.onIdle();
    expect(await latest()).toMatchObject({ status: 'stopped', results: [], attempts: [],
      reason: expect.stringContaining(available ? 'could not be bounded' : 'unavailable'),
    });
    expect(provider.calls).toHaveLength(0);
  });
});

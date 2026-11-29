import { describe, it, expect, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/platform/config.js';
import { MockGitHubClient, MockLLMProvider } from '../src/adapters/mocks.js';

/**
 * No-DB route smoke tests via app.inject(). `/health` and the validation/error
 * envelope don't touch the database (postgres-js connects lazily), so these run
 * without Docker. DB-backed routes are covered in integration.test.ts.
 */
const config = loadConfig({ ...process.env, NODE_ENV: 'test' } as NodeJS.ProcessEnv);

describe('routes (no DB)', () => {
  it('GET /health → ok', async () => {
    const app = await buildApp({ config });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    await app.close();
  });

  it('reads empty intent with the authenticated workspace and rejects an unknown PR', async () => {
    const workspace = { id: crypto.randomUUID(), name: 'Test workspace' };
    const app = await buildApp({ config, overrides: { auth: {
      currentUser: async () => ({ id: crypto.randomUUID(), name: 'Tester', email: 'test@example.com' }),
      currentWorkspace: async () => workspace,
    } } });
    const prId = crypto.randomUUID();
    const getPull = vi.spyOn(app.container.reviewRepo, 'getPull')
      .mockResolvedValueOnce({ id: prId } as NonNullable<Awaited<ReturnType<typeof app.container.reviewRepo.getPull>>>)
      .mockResolvedValueOnce(undefined);
    vi.spyOn(app.container.reviewRepo, 'getIntent').mockResolvedValue(undefined);
    try {
      const response = await app.inject({ url: `/pulls/${prId}/intent` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toBeNull();
      expect(getPull).toHaveBeenCalledWith(workspace.id, prId);
      const unknown = await app.inject({ url: `/pulls/${crypto.randomUUID()}/intent`, method: 'POST' });
      expect(unknown.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('POST /settings/test-connection (github) returns structured ConnTestResult', async () => {
    const app = await buildApp({
      config,
      overrides: { github: new MockGitHubClient({ login: 'octocat' }) },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/settings/test-connection',
      payload: { provider: 'github' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.provider).toBe('github');
    expect(body.ok).toBe(true);
    expect(body.message).toContain('octocat');
    await app.close();
  });

  it('POST /settings/test-connection (openai) uses injected LLM listModels', async () => {
    const app = await buildApp({
      config,
      overrides: {
        llm: { openai: new MockLLMProvider('openai', { models: [{ id: 'gpt-4.1', provider: 'openai' }] }) },
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/settings/test-connection',
      payload: { provider: 'openai' },
    });
    expect(res.json().ok).toBe(true);
    await app.close();
  });

  it('returns 422 structured error on invalid body', async () => {
    const app = await buildApp({ config });
    const res = await app.inject({
      method: 'POST',
      url: '/settings/test-connection',
      payload: { provider: 'not-a-provider' },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('validation_error');
    await app.close();
  });
});

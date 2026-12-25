import { readFile } from 'node:fs/promises';
import Fastify from 'fastify';
import { validatorCompiler } from 'fastify-type-provider-zod';
import { expect, it, vi } from 'vitest';
import { OctokitGitHubClient } from '../../adapters/github/octokit.js';
import type { Container } from '../../platform/container.js';
import ciRoutes from './routes.js';

it.each([true, false])('imports a pull_request job result only when the workflow matches (%s)', async (matches) => {
  const agent = { id: '8e03cd55-4a16-4a7b-a31e-d41bc830e175', name: 'Review Agent', provider: 'openrouter' };
  const repo = 'acme/repo';
  const workflowPath = '.github/workflows/devdigest-review.yml';
  const workflow = await readFile(new URL(`../../../../${workflowPath}`, import.meta.url), 'utf8');
  const installation = { id: 'installation', repo, baseBranch: 'main', status: 'installed' };
  const jobUrl = 'https://github.com/acme/repo/actions/runs/1/job/2';
  const github = new OctokitGitHubClient('test-token');
  const headSha = 'a'.repeat(40);
  vi.spyOn(github, 'getDocument').mockImplementation(async (_repo, ref, path) =>
    path === workflowPath ? (ref === headSha && !matches ? 'name: Changed workflow' : workflow) : `agent_id: ${agent.id}\nname: ${agent.name}\nmodel: openai/gpt-4.1\nsystem_prompt: Review code\n`);
  vi.spyOn(github, 'listCiWorkflowRuns').mockResolvedValue([{
    id: 1, attempt: 1, event: 'pull_request', status: 'completed', conclusion: 'success',
    url: 'https://github.com/acme/repo/actions/runs/1', createdAt: '2026-12-20T09:00:00Z',
    prNumbers: [42], sameRepo: true, baseBranches: ['main'], workflowPath, headSha,
  }]);
  vi.spyOn(github, 'listCiJobs').mockResolvedValue([{
    id: 2, name: 'review', conclusion: 'success', url: jobUrl,
    startedAt: '2026-12-20T09:00:00Z', completedAt: '2026-12-20T09:01:00Z',
  }]);

  const result = Buffer.from(JSON.stringify({
    agent_id: agent.id, agent: agent.name, pr_number: 42, verdict: 'APPROVE', findings_count: 0, cost_usd: null,
  })).toString('base64');
  const logUrl = 'https://logs.example.com/job/2';
  const fetchLog = vi.fn()
    .mockResolvedValueOnce(Response.redirect(logUrl, 302))
    .mockResolvedValueOnce(new Response(`2026-12-20T09:01:00Z DEVDIGEST_CI_RESULT=${result}\r\nJob complete\r\n`));
  vi.stubGlobal('fetch', fetchLog);

  const saveCiRun = vi.fn().mockResolvedValue(undefined);
  const tx = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    insert: vi.fn()
      .mockReturnValueOnce({ values: () => ({ returning: async () => [{ id: 'agent-run' }] }) })
      .mockReturnValueOnce({ values: saveCiRun }),
  };
  const db = {
    select: vi.fn()
      .mockReturnValueOnce({ from: () => ({ innerJoin: () => ({ where: async () => [{ installation, agent }] }) }) })
      .mockReturnValueOnce({ from: () => ({ where: () => ({ limit: async () => [{ id: 'repo' }] }) }) })
      .mockReturnValueOnce({ from: () => ({ where: () => ({ limit: async () => [{ id: 'pr' }] }) }) }),
    transaction: (work: (transaction: typeof tx) => Promise<boolean>) => work(tx),
  };
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.decorate('container', {
    db,
    github: async () => github,
    auth: {
      currentUser: async () => ({ id: 'user', name: 'Test User', email: 'user@example.com' }),
      currentWorkspace: async () => ({ id: 'workspace', name: 'Test Workspace' }),
    },
  } as unknown as Container);
  try {
    await app.register(ciRoutes);
    const response = await app.inject({ method: 'POST', url: '/ci/refresh' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ imported: matches ? 1 : 0, errors: [] });
    if (!matches) {
      expect(saveCiRun).not.toHaveBeenCalled();
      expect(fetchLog).not.toHaveBeenCalled();
      return;
    }
    expect(saveCiRun).toHaveBeenCalledWith(expect.objectContaining({
      prNumber: 42, jobUrl, runKey: `${repo}/1/1/2`, status: 'succeeded',
    }));
    expect(fetchLog).toHaveBeenNthCalledWith(2, logUrl);
  } finally {
    await app.close();
    vi.unstubAllGlobals();
  }
});

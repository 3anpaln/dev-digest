import { readFile } from 'node:fs/promises';
import Fastify from 'fastify';
import { validatorCompiler } from 'fastify-type-provider-zod';
import { expect, it, vi } from 'vitest';
import { OctokitGitHubClient } from '../../adapters/github/octokit.js';
import type { Container } from '../../platform/container.js';
import ciRoutes from './routes.js';

it.each([
  { scenario: 'matching current workflow', imported: 1 },
  { scenario: 'changed head workflow', changedHead: true },
  { scenario: 'missing head workflow', missingHead: true },
  { scenario: 'historical run from a different base workflow', changedRunBase: true },
  { scenario: 'matching GitHub base and head edits outside Studio', changedInstallation: true, needsReinstall: true },
  { scenario: 'installation without saved YAML', missingPin: true, needsReinstall: true },
  { scenario: 'legacy workflow with an OpenRouter manifest', legacy: true, needsReinstall: true },
  { scenario: 'legacy OpenAI manifest after switching to OpenRouter', manifestProvider: 'openai', legacy: true, needsReinstall: true },
  { scenario: 'matching legacy OpenAI workflow', provider: 'openai', manifestProvider: 'openai', legacy: true, imported: 1 },
])('refreshes CI results for $scenario', async ({
  provider = 'openrouter', manifestProvider = 'openrouter', legacy, changedHead, missingHead,
  changedRunBase, changedInstallation, missingPin, imported = 0, needsReinstall,
}) => {
  const agent = { id: '8e03cd55-4a16-4a7b-a31e-d41bc830e175', name: 'Review Agent', provider };
  const repo = 'acme/repo';
  const workflowPath = '.github/workflows/devdigest-review.yml';
  const currentWorkflow = await readFile(new URL(`../../../../${workflowPath}`, import.meta.url), 'utf8');
  const workflow = legacy
    ? currentWorkflow.replace('pull_request:', 'pull_request_target:')
      .replace(" && github.event.pull_request.head.ref != 'devdigest/ci'", '')
      .replaceAll('OPENROUTER_API_KEY', manifestProvider === 'openai' ? 'OPENAI_API_KEY' : 'OPENROUTER_API_KEY')
    : currentWorkflow;
  const installation = { id: 'installation', repo, baseBranch: 'main', status: 'installed', workflowYaml: missingPin ? null : workflow };
  const jobUrl = 'https://github.com/acme/repo/actions/runs/1/job/2';
  const github = new OctokitGitHubClient('test-token');
  const headSha = 'a'.repeat(40);
  const baseSha = 'b'.repeat(40);
  const runBaseSha = 'c'.repeat(40);
  const changedWorkflow = workflow.replace('name: DevDigest Review', 'name: Changed review');
  const getBranch = vi.spyOn(github, 'getCiBranchSha').mockResolvedValue(baseSha);
  const getDocument = vi.spyOn(github, 'getDocument').mockImplementation(async (_repo, ref, path) => {
    expect([headSha, baseSha, runBaseSha]).toContain(ref);
    if (path !== workflowPath) return `agent_id: ${agent.id}\nname: ${agent.name}\nprovider: ${manifestProvider}\nmodel: openai/gpt-4.1\nsystem_prompt: Review code\n`;
    if (ref === headSha && missingHead) throw Object.assign(new Error('Not found'), { status: 404 });
    if (changedInstallation || (ref === headSha && changedHead) || (ref === runBaseSha && changedRunBase)) return changedWorkflow;
    return workflow;
  });
  vi.spyOn(github, 'listCiWorkflowRuns').mockResolvedValue([{
    id: 1, attempt: 1, event: legacy ? 'pull_request_target' : 'pull_request', status: 'completed', conclusion: 'success',
    url: 'https://github.com/acme/repo/actions/runs/1', createdAt: '2026-12-20T09:00:00Z',
    sameRepo: true, workflowPath, headSha,
    pulls: [{ number: 42, baseBranch: 'main', baseSha: runBaseSha, headSha }],
  }]);
  const listJobs = vi.spyOn(github, 'listCiJobs').mockResolvedValue([{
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
    expect(response.json()).toEqual({
      imported,
      errors: needsReinstall ? [expect.stringContaining('Regenerate and install')] : [],
    });
    if (!imported) {
      expect(saveCiRun).not.toHaveBeenCalled();
      expect(fetchLog).not.toHaveBeenCalled();
      expect(listJobs).not.toHaveBeenCalled();
      return;
    }
    expect(getBranch.mock.calls).toEqual([[{ owner: 'acme', name: 'repo' }, 'main']]);
    expect(getDocument).toHaveBeenCalledWith({ owner: 'acme', name: 'repo' }, runBaseSha, workflowPath, 150_000);
    expect(listJobs.mock.calls).toEqual([[{ owner: 'acme', name: 'repo' }, 1, 1]]);
    expect(saveCiRun).toHaveBeenCalledWith(expect.objectContaining({
      prNumber: 42, jobUrl, runKey: `${repo}/1/1/2`, status: 'succeeded',
    }));
    expect(fetchLog).toHaveBeenNthCalledWith(2, logUrl);
  } finally {
    await app.close();
    vi.unstubAllGlobals();
  }
});

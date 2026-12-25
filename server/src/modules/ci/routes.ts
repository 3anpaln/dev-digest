import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { and, count, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { parse as parseYaml } from 'yaml';
import { AgentManifest, CiResultArtifact } from '@devdigest/shared';
import { agents, agentRuns, ciInstallations, ciRuns, pullRequests, repos } from '../../db/schema.js';
import { getContext } from '../_shared/context.js';
import { IdParams } from '../_shared/schemas.js';
import { NotFoundError } from '../../platform/errors.js';
import { buildCiFiles, validateWorkflow } from './bundle.js';
import { zipFiles } from './zip.js';
import { reviewSkillBody } from '../skills/review-body.js';

const ExportInput = z.object({
  repo_id: z.string().uuid(),
  delivery: z.enum(['preview', 'pr', 'zip']).default('preview'),
  triggers: z.array(z.enum(['opened', 'synchronize', 'reopened'])).min(2).max(3).default(['opened', 'synchronize']),
  post_as: z.enum(['github_review', 'pr_comment', 'none']).default('github_review'),
  workflow: z.string().max(100_000).optional(),
  bundle_revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
const workflowPath = '.github/workflows/devdigest-review.yml';
const commitSha = /^[0-9a-f]{40}$/;
const RunsQuery = z.object({ page: z.coerce.number().int().min(1).default(1), agent_id: z.string().uuid().optional() });

function repoRef(fullName: string) {
  const [owner, name, ...extra] = fullName.split('/');
  if (!owner || !name || extra.length) throw new Error('Repository must use owner/name format');
  return { owner, name };
}

async function refreshWorkspace(app: FastifyInstance, workspaceId: string, agentId?: string) {
  const installations = await app.container.db.select({ installation: ciInstallations, agent: agents })
    .from(ciInstallations).innerJoin(agents, eq(agents.id, ciInstallations.agentId))
    .where(agentId
      ? and(eq(ciInstallations.workspaceId, workspaceId), eq(ciInstallations.agentId, agentId))
      : eq(ciInstallations.workspaceId, workspaceId));
  const github = await app.container.github();
  const getDocument = github.getDocument?.bind(github);
  if (!github.getCiBranchSha || !getDocument || !github.listCiWorkflowRuns || !github.listCiJobs || !github.getCiJobLogs) {
    throw new Error('GitHub Actions log import is unavailable');
  }
  let imported = 0;
  const errors: string[] = [];
  for (const { installation, agent } of installations) {
    const ref = repoRef(installation.repo);
    try {
      const expectedWorkflow = installation.workflowYaml;
      if (!expectedWorkflow) {
        errors.push(`${installation.repo}: No saved workflow to verify. Regenerate and install the workflow from Studio.`);
        continue;
      }
      const slug = agent.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'review-agent';
      const manifestPath = `.devdigest/agents/${slug}.yaml`;
      const readAtCommit = async (sha: string, path: string, maxBytes: number): Promise<string | null> => {
        if (!commitSha.test(sha)) return null;
        try { return await getDocument(ref, sha, path, maxBytes); }
        catch (error) {
          if ((error as { status?: number })?.status === 404) return null;
          throw error;
        }
      };
      const readManifest = async (sha: string) => {
        const text = await readAtCommit(sha, manifestPath, 100_000);
        const result = AgentManifest.safeParse(text === null ? null : parseYaml(text));
        if (result.success && result.data.agent_id === agent.id && result.data.name === agent.name) return result.data;
        return null;
      };
      const baseSha = await github.getCiBranchSha(ref, installation.baseBranch);
      if (await readAtCommit(baseSha, workflowPath, 150_000) !== expectedWorkflow) {
        errors.push(`${installation.repo}: The base branch workflow differs from the saved installation. Regenerate and install the workflow from Studio.`);
        continue;
      }
      const installedManifest = await readManifest(baseSha);
      if (!installedManifest) continue;
      const { provider } = agent;
      if (installedManifest.provider !== provider) {
        errors.push(`${installation.repo}: The installed manifest uses a different provider. Regenerate and install the workflow from Studio.`);
        continue;
      }
      const requiredTriggers = ['opened', 'synchronize'];
      // The saved agent provider selects the policy. A failed current validation must never fall back to legacy.
      const currentExport = provider === 'openrouter';
      const workflowIssue = validateWorkflow(expectedWorkflow, installation.baseBranch, requiredTriggers,
        currentExport ? {} : { legacyProvider: provider });
      if (workflowIssue) {
        if (currentExport) errors.push(`${installation.repo}: ${workflowIssue} Regenerate and install the workflow from Studio.`);
        continue;
      }
      const expectedEvent = currentExport ? 'pull_request' : 'pull_request_target';
      if (installation.status !== 'installed') await app.container.db.update(ciInstallations)
        .set({ status: 'installed' }).where(and(
          eq(ciInstallations.id, installation.id),
          eq(ciInstallations.status, installation.status),
          eq(ciInstallations.baseBranch, installation.baseBranch),
          eq(ciInstallations.workflowYaml, expectedWorkflow),
        ));

      const runs = await github.listCiWorkflowRuns(ref);
      for (const run of runs) {
        if (run.workflowPath !== workflowPath || run.event !== expectedEvent ||
          run.status !== 'completed' || !run.sameRepo || !run.attempt) continue;
        const candidates = run.pulls.filter((pull) =>
          pull.baseBranch === installation.baseBranch && pull.headSha === run.headSha && commitSha.test(pull.headSha));
        const [pull] = candidates;
        if (!pull || candidates.length !== 1) continue;
        // For pull_request, require the same pinned workflow on both inputs to the merge.
        const runBaseWorkflow: string | null = pull.baseSha === baseSha
          ? expectedWorkflow : await readAtCommit(pull.baseSha, workflowPath, 150_000);
        if (runBaseWorkflow !== expectedWorkflow) continue;
        if (currentExport && await readAtCommit(pull.headSha, workflowPath, 150_000) !== expectedWorkflow) continue;
        const manifest = pull.baseSha === baseSha ? installedManifest : await readManifest(pull.baseSha);
        if (!manifest || manifest.provider !== provider) continue;
        const jobs = await github.listCiJobs(ref, run.id, run.attempt);
        const job = jobs.find((entry) => entry.name === 'review' && entry.conclusion != null);
        if (!job) continue;
        const log = await github.getCiJobLogs(ref, job.id);
        const encoded = [...log.matchAll(/DEVDIGEST_CI_RESULT=([A-Za-z0-9+/=]+)/g)].at(-1)?.[1];
        if (!encoded || encoded.length > 128_000) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')); } catch { continue; }
        const artifact = CiResultArtifact.safeParse(parsed);
        if (!artifact.success || artifact.data.agent_id !== agent.id || artifact.data.pr_number !== pull.number || artifact.data.agent !== agent.name) continue;
        const prNumber = pull.number;
        const [repoRow] = await app.container.db.select().from(repos)
          .where(and(eq(repos.workspaceId, workspaceId), eq(repos.fullName, installation.repo))).limit(1);
        if (!repoRow) continue;
        const [pr] = await app.container.db.select().from(pullRequests)
          .where(and(eq(pullRequests.repoId, repoRow.id), eq(pullRequests.number, prNumber))).limit(1);
        const runKey = `${installation.repo}/${run.id}/${run.attempt}/${job.id}`;
        const created = await app.container.db.transaction(async (tx) => {
          const [existing] = await tx.select({ id: ciRuns.id }).from(ciRuns).where(eq(ciRuns.runKey, runKey)).limit(1);
          if (existing) return false;
          const isFailureVerdict = artifact.data.verdict === 'REQUEST_CHANGES';
          const [savedRun] = await tx.insert(agentRuns).values({
            workspaceId, agentId: agent.id, prId: pr?.id ?? null, provider: manifest.provider, model: manifest.model,
            ranAt: job.completedAt ? new Date(job.completedAt) : new Date(run.createdAt),
            durationMs: artifact.data.duration_ms ?? null, status: 'done', source: 'ci',
            findingsCount: artifact.data.findings_count, blockers: isFailureVerdict ? artifact.data.critical ?? 0 : 0,
            grounding: 'verified-github-actions',
          }).returning({ id: agentRuns.id });
          await tx.insert(ciRuns).values({
            agentRunId: savedRun!.id, ciInstallationId: installation.id, prNumber,
            ranAt: job.completedAt ? new Date(job.completedAt) : new Date(run.createdAt),
            status: isFailureVerdict ? 'failed' : 'succeeded', findingsCount: artifact.data.findings_count,
            costUsd: artifact.data.cost_usd, verdict: artifact.data.verdict ?? null,
            durationMs: artifact.data.duration_ms ?? null, jobUrl: job.url, githubUrl: run.url,
            runKey, source: 'github-actions',
          });
          return true;
        });
        if (created) imported++;
      }
    } catch (error) {
      errors.push(`${installation.repo}: ${error instanceof Error ? error.message : 'refresh failed'}`);
    }
  }
  return { imported, errors };
}

export default async function ciRoutes(base: FastifyInstance) {
  const app = base.withTypeProvider<ZodTypeProvider>();

  app.get('/agents/:id/ci', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(app.container, req);
    const agent = await app.container.db.select({ id: agents.id }).from(agents)
      .where(and(eq(agents.id, req.params.id), eq(agents.workspaceId, workspaceId))).limit(1);
    if (!agent.length) throw new NotFoundError('Agent not found');
    return app.container.db.select().from(ciInstallations)
      .where(and(eq(ciInstallations.workspaceId, workspaceId), eq(ciInstallations.agentId, req.params.id)))
      .orderBy(desc(ciInstallations.installedAt));
  });

  app.post('/agents/:id/ci/refresh', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(app.container, req);
    const exists = await app.container.db.select({ id: agents.id }).from(agents)
      .where(and(eq(agents.id, req.params.id), eq(agents.workspaceId, workspaceId))).limit(1);
    if (!exists.length) throw new NotFoundError('Agent not found');
    return refreshWorkspace(app, workspaceId, req.params.id);
  });

  app.post('/agents/:id/ci/export', { schema: { params: IdParams, body: ExportInput } }, async (req, reply) => {
    const { workspaceId } = await getContext(app.container, req);
    const [agent] = await app.container.db.select().from(agents)
      .where(and(eq(agents.id, req.params.id), eq(agents.workspaceId, workspaceId))).limit(1);
    if (!agent) throw new NotFoundError('Agent not found');
    const [repo] = await app.container.db.select().from(repos)
      .where(and(eq(repos.id, req.body.repo_id), eq(repos.workspaceId, workspaceId))).limit(1);
    if (!repo) throw new NotFoundError('Repository not found in this workspace');
    const [existingInstallation] = await app.container.db.select().from(ciInstallations)
      .where(and(eq(ciInstallations.workspaceId, workspaceId), eq(ciInstallations.repo, repo.fullName))).limit(1);
    if (existingInstallation && existingInstallation.agentId !== agent.id) {
      return reply.code(409).send({ error: { message: 'This repository already has a CI agent installed. Remove or update that installation first.', code: 'ci_agent_conflict' } });
    }
    if (!/^[A-Za-z0-9._/-]+$/.test(repo.defaultBranch) || repo.defaultBranch.startsWith('/') || repo.defaultBranch.includes('..')) {
      return reply.code(422).send({ error: { message: 'Repository default branch name cannot be represented safely in the workflow.', code: 'invalid_default_branch' } });
    }
    if (agent.provider !== 'openrouter') {
      return reply.code(422).send({ error: { message: 'Choose OpenRouter and a model in the agent settings before exporting to CI.', code: 'ci_requires_openrouter' } });
    }
    const linked = await app.container.agentsRepo.linkedSkills(workspaceId, agent.id);
    const config = {
      repo: repo.fullName,
      base: repo.defaultBranch,
      agent: { id: agent.id, name: agent.name, model: agent.model,
        systemPrompt: agent.systemPrompt, strategy: agent.strategy, ciFailOn: agent.ciFailOn },
      skills: linked.filter(({ skill }) => skill.enabled).map(({ skill }) => {
        const slug = skill.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
        return { name: slug ? slug + '-' + skill.id : skill.id, body: reviewSkillBody(skill) };
      }),
      triggers: req.body.triggers,
      postAs: req.body.post_as,
    } as const;
    const files = await buildCiFiles(config);
    const bundleRevision = createHash('sha256').update(JSON.stringify(files.filter((file) => !file.editable))).digest('hex');
    if (req.body.bundle_revision && req.body.bundle_revision !== bundleRevision) {
      return reply.code(409).send({ error: { message: 'The agent or runner changed after Preview. Regenerate the bundle before installing.', code: 'ci_bundle_changed' } });
    }
    if (req.body.workflow !== undefined) {
      const workflowFile = files.find((file) => file.path === workflowPath)!;
      const issue = validateWorkflow(req.body.workflow, config.base, req.body.triggers, { generatedWorkflow: workflowFile.contents });
      if (issue) return reply.code(422).send({ error: { message: issue, code: 'invalid_workflow' } });
      workflowFile.contents = req.body.workflow;
    }

    if (req.body.delivery === 'zip') {
      const workflowYaml = files.find((file) => file.path === workflowPath)?.contents ?? null;
      await app.container.db.insert(ciInstallations).values({
        workspaceId, agentId: agent.id, repo: repo.fullName, targetType: 'gha', status: 'zip_downloaded',
        baseBranch: repo.defaultBranch, triggers: req.body.triggers.join(','), postAs: req.body.post_as, workflowYaml,
      }).onConflictDoUpdate({ target: [ciInstallations.workspaceId, ciInstallations.repo],
        set: { agentId: agent.id, status: 'zip_downloaded', baseBranch: repo.defaultBranch, prUrl: null,
          triggers: req.body.triggers.join(','), postAs: req.body.post_as, workflowYaml } });
      const archive = zipFiles(files);
      reply.header('content-type', 'application/zip').header('content-disposition', 'attachment; filename="devdigest-ci.zip"');
      return reply.send(archive);
    }
    if (req.body.delivery === 'pr') {
      const github = await app.container.github();
      const ref = repoRef(repo.fullName);
      let pr: { url: string } | null;
      try { pr = await github.findOpenPr(ref, 'devdigest/ci'); }
      catch (error) { return reply.code(502).send({ error: { code: 'ci_pr_lookup_failed', message: `Could not check for an existing install PR: ${(error as Error).message}. No new PR was created.` } }); }
      if (!github.commitCiFiles) return reply.code(503).send({ error: { code: 'ci_publisher_unavailable', message: 'Safe CI branch publishing is unavailable. No PR was created.' } });
      let publication: { branch: string; unchanged?: boolean };
      try {
        publication = await github.commitCiFiles(ref, { branch: 'devdigest/ci', base: repo.defaultBranch,
          message: 'Add DevDigest CI review', files: files.map(({ path, contents }) => ({ path, contents })) });
      } catch (error) {
        const prior = pr ? ` Existing PR: ${pr.url}.` : ' No PR was created.';
        return reply.code(409).send({ error: { code: 'ci_branch_conflict', message: `Could not safely publish files to devdigest/ci: ${(error as Error).message}.${prior}` } });
      }
      const workflowYaml = files.find((file) => file.path === workflowPath)?.contents ?? null;
      if (!pr && publication?.unchanged && existingInstallation?.status === 'installed') {
        const [installation] = await app.container.db.update(ciInstallations).set({
          triggers: req.body.triggers.join(','), postAs: req.body.post_as, workflowYaml,
        }).where(eq(ciInstallations.id, existingInstallation.id)).returning();
        return { installation, files, pr_url: null, unchanged: true };
      }
      if (!pr) {
        try {
          const opened = await github.openPullRequest(ref, { title: 'Add DevDigest CI review', head: 'devdigest/ci',
            base: repo.defaultBranch, body: `Installs the **${agent.name}** DevDigest review agent for same-repository pull requests.\n\nPlease review the generated workflow and agent configuration before merging.` });
          pr = { url: opened.url };
        } catch (error) {
          return reply.code(502).send({ error: { code: 'ci_pr_create_failed', message: `Files are committed on devdigest/ci, but GitHub did not create the PR: ${(error as Error).message}. Retry to open the PR; no changes were pushed to ${repo.defaultBranch}.` } });
        }
      }
      const [installation] = await app.container.db.insert(ciInstallations).values({
        workspaceId, agentId: agent.id, repo: repo.fullName, targetType: 'gha', status: 'pr_open',
        baseBranch: repo.defaultBranch, prUrl: pr.url, triggers: req.body.triggers.join(','),
        postAs: req.body.post_as, workflowYaml,
      }).onConflictDoUpdate({ target: [ciInstallations.workspaceId, ciInstallations.repo],
        set: { agentId: agent.id, status: 'pr_open', baseBranch: repo.defaultBranch, prUrl: pr.url,
          triggers: req.body.triggers.join(','), postAs: req.body.post_as, workflowYaml } }).returning();
      return { installation, files, pr_url: pr.url };
    }
    return { files, bundle_revision: bundleRevision };
  });

  app.get('/ci/runs', { schema: { querystring: RunsQuery } }, async (req) => {
    const { workspaceId } = await getContext(app.container, req);
    const conditions = [eq(agentRuns.workspaceId, workspaceId), eq(agentRuns.source, 'ci')];
    if (req.query.agent_id) conditions.push(eq(agentRuns.agentId, req.query.agent_id));
    const where = and(...conditions);
    const totalRows = await app.container.db.select({ total: count() }).from(agentRuns).where(where);
    const total = totalRows[0]?.total ?? 0;
    const runs = await app.container.db.select({
      id: agentRuns.id, agentId: agentRuns.agentId, agent: agents.name, ranAt: agentRuns.ranAt,
      status: agentRuns.status, findings: agentRuns.findingsCount, durationMs: agentRuns.durationMs,
      repo: ciInstallations.repo, prNumber: ciRuns.prNumber, costUsd: ciRuns.costUsd,
      verdict: ciRuns.verdict, jobUrl: ciRuns.jobUrl, githubUrl: ciRuns.githubUrl,
    }).from(agentRuns)
      .leftJoin(agents, eq(agents.id, agentRuns.agentId))
      .leftJoin(ciRuns, eq(ciRuns.agentRunId, agentRuns.id))
      .leftJoin(ciInstallations, eq(ciInstallations.id, ciRuns.ciInstallationId))
      .where(where)
      .orderBy(desc(agentRuns.ranAt)).limit(25).offset((req.query.page - 1) * 25);
    return { runs, total, page: req.query.page, page_size: 25 };
  });

  app.post('/ci/refresh', async (req) => {
    const { workspaceId } = await getContext(app.container, req);
    return refreshWorkspace(app, workspaceId);
  });
}

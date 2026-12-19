import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { and, eq } from 'drizzle-orm';
import { serializeProjectContext } from '@devdigest/reviewer-core';
import { PrBrief, type OnboardingTour, type RunTrace } from '@devdigest/shared';
import { createDb } from '../../src/db/client.js';
import * as schema from '../../src/db/schema.js';
import { INDEXER_VERSION } from '../../src/modules/repo-intel/constants.js';
import { seedEvalBrowserFixture } from './evals-e2e.js';

const exec = promisify(execFile);
const path = 'specs/architecture.md';
const baseText = '# Review baseline\n\nThe API must go through the service layer.\n';
const publishedText = '# Published architecture\n\nThe API delegates persistence to the service layer.\n';

async function seedCheckout(root: string) {
  const checkout = join(root, 'acme', 'payments-api');
  await mkdir(join(root, 'acme'), { recursive: true });
  await mkdir(checkout);
  const git = (...args: string[]) => exec('git', ['-C', checkout, ...args]);

  await git('init', '-b', 'main');
  await git('config', 'user.email', 'fixture@example.test');
  await git('config', 'user.name', 'Project Context fixture');
  await git('config', 'core.autocrlf', 'false');
  await mkdir(join(checkout, 'specs'));
  await writeFile(join(checkout, path), baseText);
  await git('add', '--', path);
  await git('commit', '-m', 'Record PR base architecture');
  const baseSha = (await git('rev-parse', 'HEAD')).stdout.trim();

  await mkdir(join(checkout, 'docs'));
  await writeFile(join(checkout, path), publishedText);
  await writeFile(join(checkout, 'docs/architecture.md'), '# Architecture notes\n');
  await writeFile(join(checkout, 'README.md'), '# Payments API\n\n```bash\npnpm dev --filter "payments api"\n```\n');
  await git('add', '--', 'specs', 'docs', 'README.md');
  await git('commit', '-m', 'Publish current architecture');
  await git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const publishedSha = (await git('rev-parse', 'HEAD')).stdout.trim();
  return { checkout, baseSha, publishedSha };
}

async function seedBrowserData(databaseUrl: string, checkout: string, baseSha: string, publishedSha: string) {
  const handle = createDb(databaseUrl);
  try {
    await handle.db.transaction(async (tx) => {
      const [repo] = await tx.select().from(schema.repos).where(eq(schema.repos.fullName, 'acme/payments-api'));
      if (!repo) throw new Error('Seed the isolated browser database first');
      const [pull] = await tx.select().from(schema.pullRequests)
        .where(and(eq(schema.pullRequests.repoId, repo.id), eq(schema.pullRequests.number, 482)));
      const [agent] = await tx.select().from(schema.agents)
        .where(and(eq(schema.agents.workspaceId, repo.workspaceId), eq(schema.agents.name, 'General Reviewer')));
      if (!pull || !agent) throw new Error('Missing seeded browser PR or agent');
      const [review] = await tx.select().from(schema.reviews)
        .where(and(eq(schema.reviews.prId, pull.id), eq(schema.reviews.kind, 'review')));
      if (!review) throw new Error('Missing seeded browser review');

      await tx.update(schema.repos).set({ clonePath: checkout }).where(eq(schema.repos.id, repo.id));
      const index = { lastIndexedSha: publishedSha, indexerVersion: INDEXER_VERSION, status: 'partial', filesIndexed: 3 } as const;
      await tx.insert(schema.repoIndexState).values({ repoId: repo.id, ...index })
        .onConflictDoUpdate({ target: schema.repoIndexState.repoId, set: index });
      const architecture = { label: 'Architecture notes', path: 'docs/architecture.md' };
      const guide = { label: 'Repository guide', path: 'README.md' };
      const tour: OnboardingTour = {
        version: 1, branch: 'main', revision: publishedSha, indexed_files: 3, partial: true,
        sections: {
          architecture: { overview: 'The Payments API delegates persistence to the service layer.', diagram: null },
          critical_paths: [{ title: 'Persistence', description: 'Follow the service boundary.', files: [architecture] }],
          setup: [{ command: 'pnpm dev --filter "payments api"', description: 'Run from the repository root.', source: guide }],
          reading_path: [{ ...guide, description: 'Find the local start command.' }],
          first_tasks: [{ title: 'Explain the service boundary', description: 'Add one example to the architecture notes.',
            completion: 'The example identifies the persistence owner.', files: [architecture] }],
        },
        notices: {},
      };
      const saved = { json: tour, generatedAt: new Date('2026-12-07T12:00:00Z') };
      await tx.insert(schema.onboarding).values({ repoId: repo.id, ...saved })
        .onConflictDoUpdate({ target: schema.onboarding.repoId, set: saved });
      await tx.update(schema.pullRequests).set({
        baseSha, snapshotBaseSha: baseSha, snapshotHeadSha: pull.headSha,
      }).where(eq(schema.pullRequests.id, pull.id));
      const limiter = 'src/middleware/ratelimit.ts';
      const patch = ['@@ -0,0 +1,150 @@',
        ...Array.from({ length: 149 }, (_, index) => '+// Rate limiter setup ' + (index + 1)),
        '+return applyRateLimit();'].join('\n');
      await tx.update(schema.prFiles).set({ patch, additions: 150, status: 'added' })
        .where(and(eq(schema.prFiles.prId, pull.id), eq(schema.prFiles.path, limiter)));
      const brief = PrBrief.parse({
        base_sha: baseSha, head_sha: pull.headSha,
        summary: 'Add a rate limiter for unauthenticated requests.',
        intent: null, blast: null, risks: { risks: [] }, history: { history: [] },
        review_focus: [
          { file: limiter, line: 150, side: 'RIGHT', reason: 'Review the limiter entry point.' },
          // Simulate a diff response that cannot render a previously saved line.
          { file: 'src/api/users.ts', line: 45, side: 'RIGHT', reason: 'Review the affected user endpoint.' },
        ],
        evidence: { intent: 'missing', blast: 'missing', files: 'partial', description: 'available', attachments: 'available' },
        risk_targets: [],
        attribution: [{ type: 'Specs', agents: [{ id: agent.id, name: agent.name }] }],
      });
      await tx.insert(schema.prBrief).values({ prId: pull.id, json: brief })
        .onConflictDoUpdate({ target: schema.prBrief.prId, set: { json: brief } });
      const run = {
        workspaceId: repo.workspaceId,
        agentId: agent.id,
        prId: pull.id,
        provider: agent.provider,
        model: agent.model,
        status: 'done',
        findingsCount: 2,
        score: 61,
        blockers: 1,
      } as const;
      let runId = review.runId;
      if (runId) {
        await tx.update(schema.agentRuns).set(run).where(eq(schema.agentRuns.id, runId));
      } else {
        const [created] = await tx.insert(schema.agentRuns).values(run).returning({ id: schema.agentRuns.id });
        runId = created!.id;
        await tx.update(schema.reviews).set({ runId, agentId: agent.id }).where(eq(schema.reviews.id, review.id));
      }
      const { block } = serializeProjectContext([{ path, content: baseText }]);
      if (!block) throw new Error('Expected a project context block for the seeded document');
      const trace: RunTrace = {
        config: { agent: agent.name, model: agent.model, provider: agent.provider, pr: pull.number, source: 'local' },
        stats: { duration_ms: 10, tokens_in: 100, tokens_out: 50, findings: 2, grounding: 'grounded' },
        specs_read: [path],
        project_context: {
          revision: baseSha,
          documents: [{ path, tokens: 14, estimated: false, content: baseText }],
          input_limit: 100_000,
          advisory_threshold: 8_000,
        },
        prompt_assembly: { system: 'Review the change.', specs: block, user: block },
        tool_calls: [],
        raw_output: '',
        memory_pulled: [],
        log: [],
      };
      await tx.insert(schema.runTraces).values({ runId, trace })
        .onConflictDoUpdate({ target: schema.runTraces.runId, set: { trace } });
      await seedEvalBrowserFixture(tx, repo.workspaceId, agent, {
        runId, prId: pull.id, repoId: repo.id, number: pull.number, title: pull.title, baseSha, headSha: pull.headSha,
      });
    });
  } finally {
    await handle.close();
  }
}

const root = process.env.DEVDIGEST_CLONE_DIR;
const databaseUrl = process.env.DATABASE_URL;
if (!root || !isAbsolute(root) || !databaseUrl) {
  throw new Error('Set the isolated browser database URL and an absolute temporary DEVDIGEST_CLONE_DIR');
}
const { checkout, baseSha, publishedSha } = await seedCheckout(root);
await seedBrowserData(databaseUrl, checkout, baseSha, publishedSha);

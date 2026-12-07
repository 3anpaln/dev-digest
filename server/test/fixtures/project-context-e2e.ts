import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { and, eq } from 'drizzle-orm';
import { serializeProjectContext } from '@devdigest/reviewer-core';
import type { RunTrace } from '@devdigest/shared';
import { createDb } from '../../src/db/client.js';
import * as schema from '../../src/db/schema.js';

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
  await git('add', '--', 'specs', 'docs');
  await git('commit', '-m', 'Publish current architecture');
  await git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return { checkout, baseSha };
}

async function seedTrace(databaseUrl: string, checkout: string, baseSha: string) {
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
      await tx.update(schema.pullRequests).set({ baseSha }).where(eq(schema.pullRequests.id, pull.id));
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
const { checkout, baseSha } = await seedCheckout(root);
await seedTrace(databaseUrl, checkout, baseSha);

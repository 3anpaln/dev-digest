import type { EvalConfiguration, EvalFixture } from '@devdigest/shared';
import type { Db } from '../../src/db/client.js';
import * as schema from '../../src/db/schema.js';
import { buildEvalDataset, evalHash } from '../../src/modules/evals/run-plan.js';
import { scoreEvalInput } from '../../src/modules/evals/scoring.js';
import { EVAL_ENGINE_VERSION, EVAL_SCORER_VERSION } from '../../src/modules/evals/ports.js';

export async function seedEvalBrowserFixture(
  db: Pick<Db, 'insert'>,
  workspaceId: string, agent: typeof schema.agents.$inferSelect,
  source: { runId: string; prId: string; repoId: string; title: string; number: number; baseSha: string; headSha: string },
) {
  const [skill] = await db.insert(schema.skills).values({
    workspaceId, name: 'Sample eval skill', description: 'Checks the seeded eval workflow.',
    type: 'custom', source: 'manual', body: 'Review changed values.',
  }).returning();
  await db.insert(schema.agentSkills).values({ agentId: agent.id, skillId: skill!.id });
  const { runId, ...metadata } = source;
  await db.insert(schema.evalReviewEvidence).values({
    runId, skillIds: [skill!.id],
    fixture: {
      rawDiff: [
        'diff --git a/src/config.ts b/src/config.ts', '--- a/src/config.ts', '+++ b/src/config.ts',
        '@@ -12 +12 @@', '-const mode = "legacy";', '+const mode = "updated";',
        'diff --git a/src/api/users.ts b/src/api/users.ts', '--- a/src/api/users.ts', '+++ b/src/api/users.ts',
        '@@ -45 +45 @@', '-return user;', '+return formatUser(user);',
      ].join('\n'),
      metadata: { ...metadata, revisionSource: 'pr-snapshot' },
      context: {}, omissions: ['Source review enrichment'],
    } satisfies EvalFixture,
  });
  const owner = { kind: 'agent', id: agent.id } as const;
  const fixture: EvalFixture = {
    rawDiff: ['diff --git a/src/sample.ts b/src/sample.ts', '--- a/src/sample.ts', '+++ b/src/sample.ts',
      '@@ -1 +1,2 @@', ' export const base = 1;', '+export const sample = 2;'].join('\n'),
    metadata: { title: 'Sample result' }, context: {}, omissions: ['Source review enrichment'],
  };
  const name = 'Sample location expectation';
  const expectation = { kind: 'must_find', file: 'src/sample.ts', startLine: 2, endLine: 2 } as const;
  const [entry] = await db.insert(schema.evalCases).values({
    workspaceId, ownerKind: owner.kind, ownerId: owner.id, name, fixture, inputDiff: fixture.rawDiff,
    expectedOutput: expectation, state: 'active',
  }).returning({ id: schema.evalCases.id });
  const dataset = buildEvalDataset(owner, agent.name, [{
    id: entry!.id, owner, name, expectation, fixture, source: null, state: 'active', revision: 1,
    notes: null, latest: null,
  }]);
  const group = dataset.inputs[0]!;
  const finding = {
    id: 'example', title: 'Verify the new sample value', rationale: 'Check the expected value.',
    category: 'bug', severity: 'WARNING', file: 'src/sample.ts', start_line: 2, end_line: 2, confidence: 1,
  } as const;
  for (const isBaseline of [true, false]) {
    const systemPrompt = isBaseline ? 'Review changes.' : 'Review changes and verify added values.';
    const config = {
      agentId: agent.id, agentName: agent.name, agentVersion: agent.version, strategy: 'single-pass',
      model: { provider: agent.provider, model: agent.model }, modelMode: 'saved',
      allowRetry: false, promptVersion: evalHash(systemPrompt), skills: [],
    } satisfies Omit<EvalConfiguration, 'fingerprint'>;
    const configuration = { ...config, fingerprint: evalHash(config) };
    const result = scoreEvalInput(group.cases, isBaseline ? [] : [finding], isBaseline ? 0 : 1, 0);
    const date = new Date(isBaseline ? '2026-01-02T09:00:00Z' : '2026-01-03T09:00:00Z');
    const [run] = await db.insert(schema.evalDatasetRuns).values({
      workspaceId, ownerKind: owner.kind, ownerId: owner.id, ownerName: agent.name, agentId: agent.id,
      requestId: crypto.randomUUID(), planId: evalHash(configuration), datasetVersion: dataset.version,
      scorerVersion: EVAL_SCORER_VERSION, status: 'completed', createdAt: date, startedAt: date, completedAt: date,
      plannedRequests: 1, maxAttempts: 1, caseCount: 1, inputCount: 1,
      attempts: 1, knownAttempts: 1, settledAttempts: 1, knownUsd: 0.001, metrics: result.metrics, configuration,
      snapshot: { dataset, configuration, systemPrompt, skillBodies: [], repoIntel: false,
        engineVersion: EVAL_ENGINE_VERSION, outputTokens: 4096, inputLimit: 65_536, chunks: {} },
    }).returning({ id: schema.evalDatasetRuns.id });
    await db.insert(schema.evalRunResults).values({
      runId: run!.id, inputId: group.id, result: { ...result, inputId: group.id, dropped: [] },
    });
  }
  const skillOwner = { kind: 'skill', id: skill!.id } as const;
  const failedAt = new Date('2026-01-01T09:00:00Z');
  const configuration: EvalConfiguration = {
    agentId: agent.id, agentName: agent.name, agentVersion: agent.version, strategy: 'single-pass',
    model: { provider: agent.provider, model: agent.model }, modelMode: 'saved',
    allowRetry: false, promptVersion: evalHash(agent.systemPrompt), skills: [],
    fingerprint: evalHash({ agent: agent.id, skill: skill!.id }),
  };
  await db.insert(schema.evalDatasetRuns).values({
    workspaceId, ownerKind: skillOwner.kind, ownerId: skillOwner.id, ownerName: skill!.name, agentId: agent.id,
    requestId: crypto.randomUUID(), planId: configuration.fingerprint, datasetVersion: evalHash(skillOwner),
    scorerVersion: EVAL_SCORER_VERSION, status: 'failed', createdAt: failedAt, startedAt: failedAt, completedAt: failedAt,
    failure: 'Seeded evaluation failure.', plannedRequests: 1, maxAttempts: 1, caseCount: 1, inputCount: 1,
    configuration,
    snapshot: { dataset: { owner: skillOwner, ownerName: skill!.name, version: evalHash(skillOwner), inputs: [] },
      configuration, systemPrompt: agent.systemPrompt, skillBodies: [], repoIntel: false,
      engineVersion: EVAL_ENGINE_VERSION, outputTokens: 4096, inputLimit: 65_536, chunks: {} },
  });
}

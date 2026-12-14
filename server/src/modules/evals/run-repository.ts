import { and, asc, desc, eq, gt, lte, or, sql } from 'drizzle-orm';
import { wrapUntrusted } from '@devdigest/reviewer-core';
import { EvalConfiguration, EvalMetrics, EvalRunInputResult } from '@devdigest/shared';
import type { EvalDatasetOwner, EvalDatasetRunSummary, EvalMetrics as Metrics } from '@devdigest/shared';
import type { Db } from '../../db/client.js';
import * as t from '../../db/schema.js';
import { AppError, NotFoundError, ValidationError } from '../../platform/errors.js';
import { AgentsRepository } from '../agents/repository.js';
import { isStudioSkill } from '../skills/repository.js';
import { EvalCaseRepository } from './case-repository.js';
import {
  EVAL_QUEUE_MS, EVAL_RUN_MS, EVAL_SCORER_VERSION,
  type EvalRunStore, type EvalSnapshot, type EvalWorkerStore, type RunStartRecord,
} from './ports.js';

const runs = t.evalDatasetRuns;
const { snapshot: _snapshot, ...summaryFields } = {
  id: runs.id, workspaceId: runs.workspaceId, ownerKind: runs.ownerKind, ownerId: runs.ownerId,
  ownerName: runs.ownerName, agentId: runs.agentId, requestId: runs.requestId, planId: runs.planId,
  datasetVersion: runs.datasetVersion, scorerVersion: runs.scorerVersion, status: runs.status,
  createdAt: runs.createdAt, startedAt: runs.startedAt, completedAt: runs.completedAt, failure: runs.failure,
  attempts: runs.attempts, settledAttempts: runs.settledAttempts, knownAttempts: runs.knownAttempts,
  knownUsd: runs.knownUsd, metrics: runs.metrics, configuration: runs.configuration,
  plannedRequests: runs.plannedRequests, maxAttempts: runs.maxAttempts, caseCount: runs.caseCount,
  inputCount: runs.inputCount, snapshot: runs.snapshot,
};
type RunRow = Omit<typeof runs.$inferSelect, 'snapshot'>;

function toSummary(row: RunRow): EvalDatasetRunSummary {
  return {
    id: row.id, owner: { kind: row.ownerKind, id: row.ownerId }, ownerName: row.ownerName, status: row.status,
    createdAt: row.createdAt.toISOString(), startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null, datasetVersion: row.datasetVersion,
    scorerVersion: row.scorerVersion, configuration: EvalConfiguration.parse(row.configuration),
    plannedRequests: row.plannedRequests, maxAttempts: row.maxAttempts, caseCount: row.caseCount,
    inputCount: row.inputCount, attempts: row.settledAttempts,
    unsettledAttempts: row.attempts - row.settledAttempts, failure: row.failure,
    cost: {
      knownUsd: row.attempts === 0 || row.knownAttempts > 0 ? row.knownUsd : null,
      complete: row.attempts === row.knownAttempts,
    },
    metrics: row.metrics ? EvalMetrics.parse(row.metrics) : null,
  };
}

function scopeOwner(owner?: EvalDatasetOwner) {
  return owner && and(eq(runs.ownerKind, owner.kind), eq(runs.ownerId, owner.id));
}

function parseCursor(cursor: string) {
  const [when, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const created = when && new Date(when);
  if (!created || !Number.isFinite(+created) || !id || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
    throw new ValidationError('Invalid eval history cursor.');
  }
  return { created, id };
}

export class EvalRunRepository extends EvalCaseRepository implements EvalRunStore, EvalWorkerStore {
  constructor(db: Db, private readonly agentsRepo: AgentsRepository) { super(db); }

  async agent(workspaceId: string, id: string) {
    return this.db.transaction(async (tx) => {
      const [agent] = await tx.select().from(t.agents)
        .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.id, id)));
      if (!agent) throw new NotFoundError('Reviewer agent not found.');
      const linked = await this.agentsRepo.linkedSkills(workspaceId, id, tx);
      return {
        id, name: agent.name, version: agent.version, systemPrompt: agent.systemPrompt, strategy: agent.strategy,
        repoIntel: agent.repoIntel, model: { model: agent.model, provider: agent.provider },
        skills: linked.filter(({ skill }) => skill.enabled).map(({ skill }) => ({
          id: skill.id, name: skill.name, version: skill.version,
          body: isStudioSkill(skill) ? skill.body : wrapUntrusted('legacy-skill', skill.body),
        })),
      };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  }

  async eligibleAgents(workspaceId: string, skillId: string) {
    await this.ownerName(workspaceId, { kind: 'skill', id: skillId });
    return this.db.select({ id: t.agents.id, name: t.agents.name }).from(t.agentSkills)
      .innerJoin(t.agents, eq(t.agents.id, t.agentSkills.agentId))
      .innerJoin(t.skills, eq(t.skills.id, t.agentSkills.skillId))
      .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agentSkills.skillId, skillId), eq(t.skills.enabled, true)))
      .orderBy(asc(t.agents.name), asc(t.agents.id));
  }

  async run(workspaceId: string, id: string) {
    const [row] = await this.db.select().from(runs)
      .where(and(eq(runs.workspaceId, workspaceId), eq(runs.id, id)));
    if (!row) throw new NotFoundError('Eval run not found.');
    return { summary: toSummary(row), snapshot: row.snapshot as EvalSnapshot };
  }

  async results(runId: string) {
    const rows = await this.db.select({ result: t.evalRunResults.result }).from(t.evalRunResults)
      .where(eq(t.evalRunResults.runId, runId)).orderBy(asc(t.evalRunResults.inputId));
    return rows.map(({ result }) => EvalRunInputResult.parse(result));
  }

  async runs(workspaceId: string, owner: EvalDatasetOwner | undefined, cursor: string | undefined) {
    const after = cursor ? parseCursor(cursor) : undefined;
    const rows = await this.db.select({
      ...summaryFields, createdCursor: sql<string>`to_char(${runs.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    }).from(runs).where(and(
      eq(runs.workspaceId, workspaceId), scopeOwner(owner), after && sql`
        (${runs.createdAt}, ${runs.id}) < (${Buffer.from(cursor!, 'base64url').toString('utf8').split('|')[0]}::timestamptz, ${after.id}::uuid)`,
    )).orderBy(desc(runs.createdAt), desc(runs.id)).limit(31);
    const page = rows.slice(0, 30);
    const last = page.at(-1);
    return {
      runs: page.map(toSummary),
      nextCursor: rows.length > 30 && last
        ? Buffer.from(last.createdCursor + '|' + last.id).toString('base64url')
        : null,
    };
  }

  async existing(workspaceId: string, requestId: string, agentId: string, planId: string) {
    const [row] = await this.db.select(summaryFields).from(runs)
      .where(and(eq(runs.workspaceId, workspaceId), eq(runs.requestId, requestId)));
    if (row && (row.agentId !== agentId || row.planId !== planId)) {
      throw new AppError('eval_request_conflict', 'This request ID already belongs to another run.', 409);
    }
    return row && toSummary(row);
  }

  async start(record: RunStartRecord) {
    const { snapshot, workspaceId, requestId, planId, plannedRequests, maxAttempts } = record;
    const { dataset, configuration } = snapshot;
    const [row] = await this.db.insert(runs).values({
      workspaceId, requestId, planId, snapshot, plannedRequests, maxAttempts,
      ownerKind: dataset.owner.kind, ownerId: dataset.owner.id, ownerName: dataset.ownerName,
      agentId: configuration.agentId, configuration,
      datasetVersion: dataset.version, scorerVersion: EVAL_SCORER_VERSION,
      caseCount: dataset.inputs.reduce((sum, input) => sum + input.cases.length, 0),
      inputCount: dataset.inputs.length,
    }).onConflictDoNothing().returning(summaryFields);
    if (row) return toSummary(row);
    const existing = await this.existing(workspaceId, requestId, configuration.agentId, planId);
    if (existing) return existing;
    throw new AppError('eval_run_active', 'An evaluation is already queued or running in this workspace.', 409);
  }

  async claim(id: string) {
    const now = new Date();
    const [row] = await this.db.update(runs).set({ status: 'running', startedAt: now })
      .where(and(eq(runs.id, id), eq(runs.status, 'queued'), gt(runs.createdAt, new Date(+now - EVAL_QUEUE_MS))))
      .returning({ snapshot: runs.snapshot, maxAttempts: runs.maxAttempts, scorerVersion: runs.scorerVersion });
    return row && { ...row, snapshot: row.snapshot as EvalSnapshot, deadline: +now + EVAL_RUN_MS };
  }

  async recover() {
    const now = new Date();
    await this.db.update(runs).set({ status: 'failed', completedAt: now,
      failure: 'The run was interrupted or expired. Completed results are available in the run detail.',
    }).where(or(
      and(eq(runs.status, 'queued'), lte(runs.createdAt, new Date(+now - EVAL_QUEUE_MS))),
      and(eq(runs.status, 'running'), lte(runs.startedAt, new Date(+now - EVAL_RUN_MS))),
    ));
    const rows = await this.db.select({ id: runs.id }).from(runs).where(eq(runs.status, 'queued'))
      .orderBy(asc(runs.createdAt), asc(runs.id)).limit(100);
    return rows.map(({ id }) => id);
  }

  async reserve(id: string) {
    const [row] = await this.db.update(runs).set({ attempts: sql`${runs.attempts} + 1` })
      .where(and(eq(runs.id, id), eq(runs.status, 'running'),
        gt(runs.startedAt, new Date(Date.now() - EVAL_RUN_MS)),
        sql`${runs.attempts} < ${runs.maxAttempts}`))
      .returning({ id: runs.id });
    return Boolean(row);
  }

  async releaseAttempt(id: string) {
    await this.db.update(runs).set({ attempts: sql`${runs.attempts} - 1` })
      .where(and(eq(runs.id, id), gt(runs.attempts, runs.settledAttempts)));
  }

  async recordAttempt(id: string, costUsd: number | null) {
    await this.db.update(runs).set({
      settledAttempts: sql`${runs.settledAttempts} + 1`,
      ...(costUsd !== null && {
        knownAttempts: sql`${runs.knownAttempts} + 1`,
        knownUsd: sql`${runs.knownUsd} + ${costUsd}`,
      }),
    }).where(and(eq(runs.id, id), gt(runs.attempts, runs.settledAttempts)));
  }

  async saveResult(id: string, result: EvalRunInputResult) {
    await this.db.transaction(async (tx) => {
      const [run] = await tx.select({ id: runs.id }).from(runs)
        .where(and(eq(runs.id, id), eq(runs.status, 'running'))).for('update');
      if (run) await tx.insert(t.evalRunResults).values({ runId: id, inputId: result.inputId, result });
    });
  }

  async finish(id: string, metrics: Metrics | null, failure: string | null) {
    await this.db.update(runs).set({
      status: failure ? 'failed' : 'completed', completedAt: new Date(), metrics, failure,
    }).where(and(eq(runs.id, id), eq(runs.status, 'running')));
  }
}

import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { EvalExpectation, EvalFixture, EvalSource } from '@devdigest/shared';
import type { EvalCaseDetail, EvalDatasetOwner, EvalFindingPreview } from '@devdigest/shared';
import type { Db } from '../../db/client.js';
import * as t from '../../db/schema.js';
import { AppError, NotFoundError, ValidationError } from '../../platform/errors.js';
import { visibleSkills } from '../skills/repository.js';
import type { CaseValues, EvalActor, EvalCaseStore } from './ports.js';

type CaseRow = typeof t.evalCases.$inferSelect;
const evalCase = t.evalCases;
const replayUnverified = sql`${evalCase.source} is not null and
  coalesce(${evalCase.fixture}->'metadata'->>'revisionSource' not in ('git-commits', 'pr-snapshot'), true)`;

function ownerPredicate(workspaceId: string, owner: EvalDatasetOwner) {
  return and(eq(evalCase.workspaceId, workspaceId), eq(evalCase.ownerKind, owner.kind), eq(evalCase.ownerId, owner.id));
}

type CaseSummaryRow = Omit<CaseRow, 'fixture' | 'inputDiff' | 'inputFiles' | 'inputMeta' | 'sourceFindingId'>;

function caseSummary(row: CaseSummaryRow) {
  const expectation = EvalExpectation.safeParse(row.expectedOutput);
  const source = EvalSource.safeParse(row.source);
  return {
    id: row.id, owner: { kind: row.ownerKind, id: row.ownerId }, name: row.name, revision: row.revision,
    state: row.state, expectation: expectation.success ? expectation.data : null,
    source: source.success ? source.data : null,
    notes: row.notes, latest: null,
  };
}

function caseOutput(row: CaseSummaryRow & Pick<CaseRow, 'fixture'>): EvalCaseDetail {
  const parsed = EvalFixture.safeParse(row.fixture);
  const fixture = parsed.success ? parsed.data : null;
  const state = row.source && !fixture?.metadata.revisionSource ? 'legacy' : row.state;
  return { ...caseSummary({ ...row, state }), fixture };
}

function stateFor(kind: CaseValues['expectation']['kind']) {
  return kind === 'must_not_flag' ? 'draft' as const : 'active' as const;
}

export class EvalCaseRepository implements EvalCaseStore {
  constructor(protected readonly db: Db) {}

  async requireRole(actor: EvalActor, write: boolean) {
    const [member] = await this.db.select({ role: t.workspaceMembers.role }).from(t.workspaceMembers)
      .where(and(eq(t.workspaceMembers.workspaceId, actor.workspaceId), eq(t.workspaceMembers.userId, actor.userId)));
    if (!member || (write && member.role === 'viewer')) {
      throw new AppError('forbidden', 'Your workspace role does not allow this action.', 403);
    }
  }

  async ownerName(workspaceId: string, owner: EvalDatasetOwner, db: Pick<Db, 'select'> = this.db) {
    const [row] = owner.kind === 'agent'
      ? await db.select({ name: t.agents.name }).from(t.agents)
        .where(and(eq(t.agents.workspaceId, workspaceId), eq(t.agents.id, owner.id)))
      : await db.select({ name: t.skills.name }).from(t.skills)
        .where(and(eq(t.skills.id, owner.id), visibleSkills(workspaceId)));
    if (!row) throw new NotFoundError('Eval dataset owner not found.');
    return row.name;
  }

  async previewFinding(workspaceId: string, id: string) {
    return this.findingPreview(workspaceId, id, this.db);
  }

  private async findingPreview(workspaceId: string, id: string, db: Pick<Db, 'select'>, lock = false): Promise<EvalFindingPreview> {
    const query = db.select({
      finding: t.findings, agentId: t.reviews.agentId, runId: t.reviews.runId,
      prId: t.reviews.prId, evidence: t.evalReviewEvidence,
    }).from(t.findings).innerJoin(t.reviews, eq(t.reviews.id, t.findings.reviewId))
      .innerJoin(t.pullRequests, and(eq(t.pullRequests.id, t.reviews.prId), eq(t.pullRequests.workspaceId, workspaceId)))
      .leftJoin(t.agentRuns, and(eq(t.agentRuns.id, t.reviews.runId), eq(t.agentRuns.workspaceId, workspaceId),
        eq(t.agentRuns.agentId, t.reviews.agentId), eq(t.agentRuns.prId, t.reviews.prId)))
      .leftJoin(t.evalReviewEvidence, eq(t.evalReviewEvidence.runId, t.agentRuns.id))
      .where(and(eq(t.reviews.workspaceId, workspaceId), eq(t.findings.id, id)));
    const [row] = await (lock ? query.for('update', { of: t.findings }) : query);
    if (!row) throw new NotFoundError('Finding not found.');
    const { finding, agentId, runId, evidence } = row;
    const decision = finding.acceptedAt ? 'accepted' : 'dismissed';
    const decidedAt = finding.acceptedAt ?? finding.dismissedAt;
    if (!decidedAt || !agentId) throw new ValidationError('Choose a reviewed finding with an agent and a saved disposition.');
    const fixture = EvalFixture.safeParse(evidence?.fixture);
    if (!fixture.success || !runId || !fixture.data.metadata.revisionSource ||
        !fixture.data.metadata.baseSha || !fixture.data.metadata.headSha || fixture.data.metadata.prId !== row.prId) {
      throw new AppError('eval_replay_unavailable', 'The original reviewed diff is unavailable. Review the current revision again to create a case.', 409);
    }

    const name = await this.ownerName(workspaceId, { kind: 'agent', id: agentId }, db);
    const skillIds = evidence?.skillIds ?? [];
    const skills = skillIds.length ? await db.select({ id: t.skills.id, name: t.skills.name })
      .from(t.skills).where(and(visibleSkills(workspaceId), inArray(t.skills.id, skillIds))).orderBy(asc(t.skills.name)) : [];
    const expectation = EvalExpectation.safeParse({
      kind: decision === 'accepted' ? 'must_find' : 'must_not_flag',
      file: finding.file, startLine: Math.min(finding.startLine, finding.endLine),
      endLine: Math.max(finding.startLine, finding.endLine),
    });
    if (!expectation.success) throw new ValidationError('This finding does not have a usable file and line range.');
    return {
      source: { findingId: id, agentId, runId, decision, decidedAt: decidedAt.toISOString() },
      name: finding.title.trim().slice(0, 200) || 'Review finding', expectation: expectation.data,
      state: stateFor(expectation.data.kind), fixture: fixture.data,
      destinations: [{ kind: 'agent', id: agentId, name }, ...skills.map((skill) => ({ ...skill, kind: 'skill' as const }))],
    };
  }

  async saveFinding(workspaceId: string, id: string, source: EvalSource, owner: EvalDatasetOwner) {
    return this.db.transaction(async (tx) => {
      const current = await this.findingPreview(workspaceId, id, tx, true);
      if (current.source.findingId !== source.findingId || current.source.agentId !== source.agentId ||
        current.source.runId !== source.runId || current.source.decision !== source.decision ||
        current.source.decidedAt !== source.decidedAt ||
        !current.destinations.some((option) => option.id === owner.id && option.kind === owner.kind)) {
        throw new AppError('eval_preview_changed', 'The finding or destination changed. Open a new preview.', 409);
      }
      const [added] = await tx.insert(evalCase).values({
        workspaceId, ownerKind: owner.kind, ownerId: owner.id, name: current.name,
        inputDiff: current.fixture.rawDiff, inputMeta: current.fixture.metadata,
        fixture: current.fixture, expectedOutput: current.expectation, state: current.state,
        sourceFindingId: id, source: current.source,
      }).onConflictDoNothing().returning();
      if (added) return caseOutput(added);
      const [existing] = await tx.select().from(evalCase)
        .where(and(ownerPredicate(workspaceId, owner), eq(evalCase.sourceFindingId, id)));
      if (!existing) throw new AppError('eval_case_conflict', 'The case changed. Open a new preview.', 409);
      return caseOutput(existing);
    });
  }

  async createCase(workspaceId: string, owner: EvalDatasetOwner, values: CaseValues, fixture: EvalFixture) {
    const [row] = await this.db.insert(evalCase).values({
      workspaceId, ownerKind: owner.kind, ownerId: owner.id, name: values.name,
      notes: values.notes, inputDiff: fixture.rawDiff, inputMeta: fixture.metadata, fixture,
      expectedOutput: values.expectation, state: stateFor(values.expectation.kind),
    }).returning();
    return caseOutput(row!);
  }

  private async revise(workspaceId: string, id: string, revision: number, change: Partial<CaseRow>, draftOnly = false) {
    const [row] = await this.db.update(evalCase).set({ ...change, revision: revision + 1 })
      .where(and(eq(evalCase.workspaceId, workspaceId), eq(evalCase.id, id), eq(evalCase.revision, revision),
        sql`not (${replayUnverified})`,
        inArray(evalCase.state, draftOnly ? ['draft'] : ['active', 'draft']))).returning();
    if (!row) throw new AppError('eval_case_conflict', 'This case changed. Reload it before saving.', 409);
    return caseOutput(row);
  }

  editCase(workspaceId: string, id: string, values: CaseValues, revision: number) {
    return this.revise(workspaceId, id, revision, {
      name: values.name, notes: values.notes ?? null, expectedOutput: values.expectation,
    });
  }

  confirmCase(workspaceId: string, id: string, revision: number) {
    return this.revise(workspaceId, id, revision, { state: 'active' }, true);
  }

  async caseDetail(workspaceId: string, id: string) {
    const [row] = await this.db.select().from(evalCase)
      .where(and(eq(evalCase.workspaceId, workspaceId), eq(evalCase.id, id)));
    if (!row) throw new NotFoundError('Eval case not found.');
    const detail = caseOutput(row);
    if (row.state !== 'legacy') return detail;
    const entries = await this.db.select().from(t.evalRuns).where(eq(t.evalRuns.caseId, row.id))
      .orderBy(desc(t.evalRuns.ranAt), desc(t.evalRuns.id)).limit(20);
    return {
      ...detail,
      legacy: {
        rawDiff: row.inputDiff,
        expectedOutput: row.expectedOutput,
        runs: entries.map((run) => ({
          id: run.id, ranAt: run.ranAt.toISOString(), passed: run.pass, recall: run.recall,
          precision: run.precision, costUsd: run.costUsd, actualOutput: run.actualOutput,
        })),
      },
    };
  }

  async activeCases(workspaceId: string, owner: EvalDatasetOwner) {
    const rows = await this.db.select().from(evalCase)
      .where(and(ownerPredicate(workspaceId, owner), eq(evalCase.state, 'active'), sql`not (${replayUnverified})`))
      .orderBy(asc(evalCase.id)).limit(101);
    return rows.map(caseOutput);
  }

  async cases(workspaceId: string, owner: EvalDatasetOwner) {
    const rows = await this.db.select({
      id: evalCase.id, workspaceId: evalCase.workspaceId, ownerId: evalCase.ownerId, ownerKind: evalCase.ownerKind,
      name: evalCase.name, revision: evalCase.revision,
      state: sql<CaseRow['state']>`case when ${replayUnverified} then 'legacy' else ${evalCase.state} end`,
      expectedOutput: evalCase.expectedOutput, source: evalCase.source, notes: evalCase.notes,
    }).from(evalCase).where(ownerPredicate(workspaceId, owner)).orderBy(asc(evalCase.name), asc(evalCase.id));
    const latest = await this.db.execute<{ case_id: string; run_id: string; revision: number; passed: boolean }>(sql `
      select distinct on (outcome->>'caseId') outcome->>'caseId' as case_id, run.id as run_id,
        (outcome->>'revision')::int as revision, (outcome->>'passed')::boolean as passed
      from ${t.evalDatasetRuns} run
      join ${t.evalRunResults} result on result.run_id = run.id
      cross join lateral jsonb_array_elements(result.result->'outcomes') outcome
      join ${evalCase} current_case on current_case.workspace_id = run.workspace_id
        and current_case.id::text = outcome->>'caseId'
      where run.workspace_id = ${workspaceId} and run.owner_id = ${owner.id} and run.owner_kind = ${owner.kind}
        and run.status = 'completed'
      order by outcome->>'caseId', ((outcome->>'revision')::int = current_case.revision) desc, run.created_at desc, run.id desc
    `);
    const caseResults = new Map(latest.map((result) => [result.case_id, result]));
    return rows.map((row) => {
      const data = caseSummary(row);
      const result = caseResults.get(row.id);
      return { ...data, latest: result ? { runId: result.run_id, revision: result.revision, passed: result.passed } : null };
    });
  }
}

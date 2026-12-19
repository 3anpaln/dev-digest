import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { L06Experiment, L06Settings } from '@devdigest/shared';
import type { Db } from '../../db/client.js';
import { l06Experiments as experiments, l06WorkspaceSettings as settings, workspaceMembers } from '../../db/schema.js';
import { AppError } from '../../platform/errors.js';
import type { EvalActor } from './ports.js';
import type { L06Store } from './l06.js';

function fromRow(row: typeof experiments.$inferSelect): L06Experiment {
  return L06Experiment.parse({ ...row.evidence, id: row.id, status: row.status, createdAt: row.createdAt.toISOString() });
}

function evidence({ id: _id, status: _status, createdAt: _created, ...value }: L06Experiment) {
  return value;
}

export class L06Repository implements L06Store {
  constructor(private readonly db: Db) {}

  async role(actor: EvalActor) {
    const [row] = await this.db.select({ role: workspaceMembers.role }).from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, actor.workspaceId), eq(workspaceMembers.userId, actor.userId)));
    return row?.role;
  }

  async settings(workspaceId: string) {
    const [row] = await this.db.select().from(settings).where(eq(settings.workspaceId, workspaceId));
    return row && L06Settings.parse(row.settings);
  }

  async saveSettings(workspaceId: string, value: L06Settings) {
    await this.db.insert(settings).values({ workspaceId, settings: value }).onConflictDoUpdate({
      target: settings.workspaceId, set: { settings: value },
    });
  }

  async latest(workspaceId: string) {
    const [row] = await this.db.select().from(experiments).where(eq(experiments.workspaceId, workspaceId))
      .orderBy(desc(experiments.createdAt), desc(experiments.id)).limit(1);
    return row ? fromRow(row) : null;
  }

  async find(workspaceId: string, requestId: string) {
    const [row] = await this.db.select().from(experiments)
      .where(and(eq(experiments.workspaceId, workspaceId), eq(experiments.requestId, requestId)));
    return row && fromRow(row);
  }

  async create(workspaceId: string, requestId: string, experiment: L06Experiment, deadline: Date) {
    const [row] = await this.db.insert(experiments).values({
      workspaceId, requestId, deadline, id: experiment.id, createdAt: new Date(experiment.createdAt),
      status: experiment.status, evidence: evidence(experiment),
    }).onConflictDoNothing().returning();
    if (row) return fromRow(row);
    const existing = await this.find(workspaceId, requestId);
    if (existing) return existing;
    throw new AppError('conflict', 'A live sensitivity experiment is already active in this workspace.', 409);
  }

  async claim(id: string) {
    const [row] = await this.db.update(experiments).set({ status: 'running' })
      .where(and(eq(experiments.id, id), eq(experiments.status, 'queued'))).returning();
    return row && { experiment: fromRow(row), deadline: +row.deadline, revision: row.revision };
  }

  async save(experiment: L06Experiment, revision: number) {
    const [row] = await this.db.update(experiments).set({
      evidence: evidence(experiment), status: experiment.status, revision: sql`${experiments.revision} + 1`,
    }).where(and(eq(experiments.id, experiment.id), eq(experiments.status, 'running'), eq(experiments.revision, revision)))
      .returning({ revision: experiments.revision });
    return row?.revision;
  }

  async recover(now: Date) {
    const expired = await this.db.select().from(experiments)
      .where(and(inArray(experiments.status, ['queued', 'running']), lte(experiments.deadline, now)));
    for (const row of expired) {
      const run = fromRow(row);
      const stopped: L06Experiment = {
        ...run, completedAt: now.toISOString(), status: 'stopped',
        reason: 'The experiment reached its deadline. Any unconfirmed reservations remain counted.',
        attempts: run.attempts.map((attempt) => attempt.state === 'reserved' ? { ...attempt, state: 'uncertain' } : attempt),
      };
      await this.db.update(experiments).set({ status: 'stopped', evidence: evidence(stopped) })
        .where(and(eq(experiments.id, row.id), eq(experiments.status, row.status), eq(experiments.revision, row.revision)));
    }
    return this.db.select({ id: experiments.id }).from(experiments).where(eq(experiments.status, 'queued'));
  }
}

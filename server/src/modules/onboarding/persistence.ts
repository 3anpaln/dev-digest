import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import type { OnboardingTour } from '@devdigest/shared';
import type { Db } from '../../db/client.js';
import { jobs, onboarding, repos, workspaceMembers } from '../../db/schema.js';
import { AppError, NotFoundError } from '../../platform/errors.js';
import { ONBOARDING_JOB_KIND, QUEUE_TIMEOUT_MS, RUN_TIMEOUT_MS, type OnboardingJob, type OnboardingTarget } from './attempt.js';

const databaseTime = sql`clock_timestamp()`;
const queuedDeadline = sql`${jobs.scheduledAt} + ${QUEUE_TIMEOUT_MS}::double precision * interval '1 millisecond'`;
const runningDeadline = sql`${jobs.startedAt} + ${RUN_TIMEOUT_MS}::double precision * interval '1 millisecond'`;
const expired = or(
  and(eq(jobs.status, 'queued'), sql`${queuedDeadline} <= ${databaseTime}`),
  and(eq(jobs.status, 'running'), sql`${runningDeadline} <= ${databaseTime}`),
);

function repoJobs(workspaceId: string, repoId: string) {
  return and(eq(jobs.workspaceId, workspaceId), eq(jobs.kind, ONBOARDING_JOB_KIND),
    sql`${jobs.payload}->>'repoId' = ${repoId}`);
}

const attemptColumns = {
  id: jobs.id,
  status: jobs.status,
  queuedAt: jobs.scheduledAt,
  finishedAt: jobs.finishedAt,
};

export class OnboardingPersistence {
  constructor(private readonly db: Db) {}

  async read(workspaceId: string, userId: string, repoId: string) {
    const attempt = this.db.select(attemptColumns).from(jobs)
      .where(repoJobs(workspaceId, repoId)).orderBy(desc(jobs.scheduledAt), desc(jobs.id)).limit(1).as('attempt');

    const [row] = await this.db.select({
      role: workspaceMembers.role,
      project: { owner: repos.owner, name: repos.name, branch: repos.defaultBranch, clonePath: repos.clonePath },
      saved: { json: onboarding.json, generatedAt: onboarding.generatedAt },
      attempt: {
        id: attempt.id,
        status: attempt.status,
        queuedAt: attempt.queuedAt,
        finishedAt: attempt.finishedAt,
      },
    }).from(repos)
      .innerJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, repos.workspaceId), eq(workspaceMembers.userId, userId)))
      .leftJoin(onboarding, eq(onboarding.repoId, repos.id))
      .leftJoinLateral(attempt, sql`true`)
      .where(and(eq(repos.workspaceId, workspaceId), eq(repos.id, repoId)));
    return row;
  }

  async project({ workspaceId, repoId }: Pick<OnboardingTarget, 'workspaceId' | 'repoId'>) {
    const [project] = await this.db.select({ owner: repos.owner, name: repos.name, branch: repos.defaultBranch })
      .from(repos).where(and(eq(repos.workspaceId, workspaceId), eq(repos.id, repoId)));
    return project;
  }

  async enqueue(scope: Pick<OnboardingTarget, 'workspaceId' | 'repoId'>, userId: string, target: OnboardingTarget | null) {
    const { workspaceId, repoId } = scope;
    return this.db.transaction(async (tx) => {
      const [project] = await tx.select({ branch: repos.defaultBranch, role: workspaceMembers.role })
        .from(repos)
        .innerJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, repos.workspaceId), eq(workspaceMembers.userId, userId)))
        .where(and(eq(repos.workspaceId, workspaceId), eq(repos.id, repoId)))
        .for('update', { of: repos });
      if (!project) throw new NotFoundError('Repository not found.');
      if (project.role === 'viewer') throw new AppError('forbidden', 'Tour generation requires workspace edit access.', 403);

      const jobScope = repoJobs(workspaceId, repoId);
      await tx.update(jobs).set({ status: 'failed', error: 'deadline_exceeded', finishedAt: databaseTime })
        .where(and(jobScope, expired));
      const [active] = await tx.select(attemptColumns).from(jobs)
        .where(and(jobScope, inArray(jobs.status, ['queued', 'running'])))
        .orderBy(desc(jobs.scheduledAt), desc(jobs.id)).limit(1);
      if (active) return { attempt: active, job: null };

      if (!target || project.branch !== target.branch) return null;
      const payload = { ...target, workspaceId, repoId };
      const [attempt] = await tx.insert(jobs).values({
        workspaceId, kind: ONBOARDING_JOB_KIND, payload, scheduledAt: databaseTime,
      }).returning(attemptColumns);
      return { attempt: attempt!, job: { ...payload, id: attempt!.id } };
    });
  }

  async claim(job: OnboardingJob) {
    const [row] = await this.db.update(jobs).set({ status: 'running', startedAt: databaseTime, attempts: 1 })
      .where(and(repoJobs(job.workspaceId, job.repoId), eq(jobs.id, job.id),
        eq(jobs.status, 'queued'), sql`${queuedDeadline} > ${databaseTime}`))
      .returning({ remainingMs: sql<number>`greatest(0, floor(extract(epoch from (${runningDeadline} - ${databaseTime})) * 1000))`.mapWith(Number) });
    return row?.remainingMs;
  }

  async recoverExpired() {
    await this.db.update(jobs).set({ status: 'failed', error: 'deadline_exceeded', finishedAt: databaseTime })
      .where(and(eq(jobs.kind, ONBOARDING_JOB_KIND), expired));
  }

  async fail(job: OnboardingJob, reason: 'deadline_exceeded' | 'generation_failed') {
    await this.db.update(jobs).set({ status: 'failed', finishedAt: databaseTime, error: reason })
      .where(and(repoJobs(job.workspaceId, job.repoId), eq(jobs.id, job.id), eq(jobs.status, 'running')));
  }

  async publish(job: OnboardingJob, tour: OnboardingTour) {
    return this.db.transaction(async (tx) => {
      const [project] = await tx.select({ id: repos.id }).from(repos)
        .where(and(eq(repos.workspaceId, job.workspaceId), eq(repos.id, job.repoId)))
        .for('update');
      if (!project) return false;
      const scope = repoJobs(job.workspaceId, job.repoId);
      const latest = tx.select({ id: jobs.id }).from(jobs).where(scope)
        .orderBy(desc(jobs.scheduledAt), desc(jobs.id)).limit(1);
      const [completed] = await tx.update(jobs).set({ status: 'done', finishedAt: databaseTime })
        .where(and(scope, eq(jobs.id, job.id), eq(jobs.status, 'running'),
          sql`${jobs.id} = (${latest})`, sql`${runningDeadline} > ${databaseTime}`))
        .returning({ finishedAt: jobs.finishedAt });
      if (!completed?.finishedAt) return false;
      const saved = { json: tour, generatedAt: completed.finishedAt };
      await tx.insert(onboarding).values({ repoId: job.repoId, ...saved })
        .onConflictDoUpdate({ target: onboarding.repoId, set: saved });
      return true;
    });
  }
}

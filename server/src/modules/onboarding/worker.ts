import { OnboardingTour, type OnboardingAttempt } from '@devdigest/shared';
import type { JobRunner } from '../../platform/jobs.js';
import { TimeoutError, withTimeout } from '../../platform/resilience.js';
import type { OnboardingJob, OnboardingTarget } from './attempt.js';
import type { OnboardingPersistence } from './persistence.js';

type AttemptStore = Pick<OnboardingPersistence, 'enqueue' | 'claim' | 'publish' | 'fail' | 'recoverExpired'>;
type TourGenerator = (job: OnboardingJob, signal: AbortSignal) => Promise<unknown>;

export class OnboardingWorker {
  constructor(
    private readonly store: AttemptStore,
    private readonly queue: Pick<JobRunner, 'scheduleManaged'>,
    private readonly generate: TourGenerator,
    private readonly reportJobError: (jobId: string, error: unknown) => void,
  ) {}

  async enqueue(
    scope: Pick<OnboardingTarget, 'workspaceId' | 'repoId'>, userId: string, target: OnboardingTarget | null,
  ): Promise<OnboardingAttempt | null> {
    const result = await this.store.enqueue(scope, userId, target);
    if (!result) return null;
    const { attempt, job } = result;
    if (job) {
      const { done } = this.queue.scheduleManaged(job.id, () => this.run(job));
      void done.catch((error) => this.reportJobError(job.id, error));
    }
    return {
      id: attempt.id,
      status: attempt.status,
      queued_at: attempt.queuedAt.toISOString(),
      finished_at: attempt.finishedAt?.toISOString() ?? null,
    };
  }

  private async run(job: OnboardingJob) {
    const remainingMs = await this.store.claim(job);
    if (remainingMs === undefined) {
      await this.store.recoverExpired();
      return;
    }
    if (remainingMs <= 0) {
      await this.store.fail(job, 'deadline_exceeded');
      return;
    }

    const controller = new AbortController();
    try {
      const result = await withTimeout(this.generate(job, controller.signal), remainingMs);
      const tour = OnboardingTour.parse(result);
      if (tour.branch !== job.branch || tour.revision !== job.revision ||
          tour.partial !== job.partial || tour.indexed_files !== job.indexedFiles) {
        throw new Error('Generated tour metadata does not match the attempt.');
      }
      if (!await this.store.publish(job, tour)) await this.store.fail(job, 'deadline_exceeded');
    } catch (error) {
      controller.abort();
      await this.store.fail(job, error instanceof TimeoutError ? 'deadline_exceeded' : 'generation_failed');
    }
  }
}

import { describe, expect, it, vi } from 'vitest';
import type { OnboardingJob } from '../src/modules/onboarding/attempt.js';
import { OnboardingWorker } from '../src/modules/onboarding/worker.js';

const job: OnboardingJob = {
  id: 'job', workspaceId: 'workspace', repoId: 'repo', branch: 'main',
  revision: 'a'.repeat(40), indexedFiles: 20, partial: false,
  model: { provider: 'openrouter', model: 'example' },
};
const tour = {
  version: 1, branch: job.branch, revision: job.revision, indexed_files: 20, partial: false,
  sections: {
    architecture: { overview: 'Overview', diagram: null },
    critical_paths: [], setup: [], reading_path: [], first_tasks: [],
  },
  notices: {},
};

function fixture() {
  const attempt = { id: job.id, status: 'queued' as const, queuedAt: new Date(0), finishedAt: null };
  const store = {
    enqueue: vi.fn().mockResolvedValue({ attempt, job }),
    claim: vi.fn().mockResolvedValue(120_000),
    publish: vi.fn().mockResolvedValue(true),
    fail: vi.fn().mockResolvedValue(undefined),
    recoverExpired: vi.fn().mockResolvedValue(undefined),
  };
  let run: (() => Promise<void>) | undefined;
  const scheduleManaged = vi.fn((id: string, handler: () => Promise<void>) => {
    run = handler;
    return { id, done: Promise.resolve() };
  });
  const generate = vi.fn().mockResolvedValue(tour);
  const worker = new OnboardingWorker(store, { scheduleManaged }, generate, vi.fn());
  return { attempt, worker, store, scheduleManaged, generate, run: () => run!() };
}

describe('onboarding worker', () => {
  it('acknowledges a committed attempt and lets the worker publish it', async () => {
    const { worker, store, generate, run } = fixture();
    await expect(worker.enqueue(job, 'user', job)).resolves.toMatchObject({ id: job.id, status: 'queued' });
    expect(generate).not.toHaveBeenCalled();
    await run();
    expect(store.publish).toHaveBeenCalledWith(job, tour);
  });

  it('returns the active attempt without scheduling another worker', async () => {
    const { attempt, worker, store, scheduleManaged } = fixture();
    store.enqueue.mockResolvedValue({ attempt, job: null });
    await expect(worker.enqueue(job, 'user', job)).resolves.toMatchObject({ id: job.id });
    expect(scheduleManaged).not.toHaveBeenCalled();
  });

  it('does not dispatch generation when the attempt cannot be claimed', async () => {
    const { worker, store, generate, run } = fixture();
    store.claim.mockResolvedValue(undefined);
    await worker.enqueue(job, 'user', job);
    await run();
    expect(generate).not.toHaveBeenCalled();
    expect(store.recoverExpired).toHaveBeenCalledTimes(1);
  });

  it('aborts timed-out generation and fences a late model result', async () => {
    const { worker, store, generate, run } = fixture();
    vi.useFakeTimers();
    try {
      store.claim.mockResolvedValue(10);
      let finish: (value: unknown) => void = () => {};
      generate.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      await worker.enqueue(job, 'user', job);
      const done = run();
      await vi.advanceTimersByTimeAsync(10);
      await done;
      expect((generate.mock.calls[0]?.[1] as AbortSignal).aborted).toBe(true);
      finish(tour);
      expect(store.publish).not.toHaveBeenCalled();
      expect(store.fail).toHaveBeenCalledWith(job, 'deadline_exceeded');
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a tour generated for a different revision', async () => {
    const { worker, store, generate, run } = fixture();
    generate.mockResolvedValue({ ...tour, revision: 'b'.repeat(40) });
    await worker.enqueue(job, 'user', job);
    await run();
    expect(store.publish).not.toHaveBeenCalled();
    expect(store.fail).toHaveBeenCalledWith(job, 'generation_failed');
  });
});


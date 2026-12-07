import { randomUUID } from 'node:crypto';
import { PrBrief, type BriefFailure, type BriefRevision, type PrBriefResponse } from '@devdigest/shared';
import { AppError, NotFoundError } from '../../platform/errors.js';
import {
  sameRevision, type BriefScope, type BriefSnapshot, type BriefSnapshotReader, type BriefStore, type ReportBrief,
} from './ports.js';

type Attempt = { revision: BriefRevision; error?: BriefFailure };

export class BriefGenerationError extends Error {
  constructor(readonly code: BriefFailure) { super(code); }
}

export class BriefService {
  private readonly attempts = new Map<string, Attempt>();
  private readonly activeRevisions = new Set<string>();
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: BriefStore,
    private readonly snapshots: BriefSnapshotReader,
    private readonly generate: (scope: BriefScope, snapshot: BriefSnapshot, report: ReportBrief) => Promise<PrBrief>,
  ) {}

  read(scope: BriefScope): Promise<PrBriefResponse> {
    const key = this.key(scope);
    return this.serialize(key, async () => {
      const row = await this.store.read(scope);
      if (!row) throw new NotFoundError('Pull request not found');
      const parsed = PrBrief.safeParse(row.json);
      const attempt = this.attempts.get(key);
      const matching = !!attempt && sameRevision(attempt.revision, row.revision);
      const error = attempt && !matching && (!attempt.error || attempt.error === 'revision_changed')
        ? 'revision_changed' : matching ? attempt?.error : undefined;
      return {
        revision: row.revision,
        brief: parsed.success ? parsed.data : null,
        generation: error
          ? { status: 'failed', error }
          : matching ? { status: 'pending' } : { status: 'idle' },
      };
    });
  }

  start(scope: BriefScope, report: ReportBrief): Promise<void> {
    const key = this.key(scope);
    return this.serialize(key, async () => {
      const snapshot = await this.snapshots.snapshot(scope);
      if (!snapshot) throw new NotFoundError('Pull request not found');
      const revision = { base_sha: snapshot.pull.baseSha, head_sha: snapshot.pull.headSha };
      if (!revision.base_sha || !revision.head_sha) {
        throw new AppError('brief_revision_unavailable', 'Refresh pull request details to recover its revision, then try again.', 409);
      }
      const last = this.attempts.get(key);
      if (last && !last.error && sameRevision(last.revision, revision)) return;
      const revisionKey = JSON.stringify([key, revision.base_sha, revision.head_sha]);
      if (this.activeRevisions.has(revisionKey)) {
        throw new AppError('brief_revision_busy', 'A superseded generation for this revision is finishing. Try again shortly.', 409);
      }
      const attempt: Attempt = { revision };
      this.attempts.set(key, attempt);
      this.activeRevisions.add(revisionKey);
      const attemptId = randomUUID();
      void this.run(scope, key, attempt, snapshot, (data) => report({ attemptId, ...data }))
        .finally(() => this.activeRevisions.delete(revisionKey));
    });
  }

  private async run(scope: BriefScope, key: string, attempt: Attempt, snapshot: BriefSnapshot, report: ReportBrief) {
    const eligible = () => this.attempts.get(key) === attempt;
    try {
      const brief = await this.generate(scope, snapshot, report);
      await this.serialize(key, async () => {
        if (!sameRevision(brief, attempt.revision) || !eligible() ||
          !await this.store.publish(scope, brief, eligible)) {
          throw new BriefGenerationError('revision_changed');
        }
        this.attempts.delete(key);
        report({ outcome: 'published' });
      });
    } catch (error) {
      const code = error instanceof BriefGenerationError ? error.code : 'generation_failed';
      await this.serialize(key, async () => {
        if (eligible()) {
          attempt.error = code;
          const expiry = setTimeout(() => {
            if (eligible()) this.attempts.delete(key);
          }, 15 * 60_000);
          expiry.unref();
        }
      });
      report({ outcome: code });
    }
  }

  private key({ workspaceId, prId }: BriefScope) {
    return JSON.stringify([workspaceId, prId]);
  }

  // Only short storage operations and state transitions are serialized.
  private serialize<T>(key: string, work: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(key) ?? Promise.resolve()).then(work);
    const tail = result.catch(() => undefined);
    this.queues.set(key, tail);
    void tail.then(() => {
      if (this.queues.get(key) === tail) this.queues.delete(key);
    });
    return result;
  }
}

import { OnboardingTour, type FeatureModelChoice, type OnboardingPage, type RepoRef } from '@devdigest/shared';
import { AppError, NotFoundError } from '../../platform/errors.js';
import { withTimeout } from '../../platform/resilience.js';
import type { RequestContext } from '../_shared/context.js';
import { INDEXER_VERSION } from '../repo-intel/constants.js';
import type { IndexState, RepoIntel } from '../repo-intel/types.js';
import type { OnboardingPersistence } from './persistence.js';
import type { OnboardingTarget } from './attempt.js';
import type { OnboardingWorker } from './worker.js';

interface GenerationPorts {
  worker: Pick<OnboardingWorker, 'enqueue'>;
  branchHead(repo: RepoRef, branch: string): Promise<string>;
  model(workspaceId: string): Promise<FeatureModelChoice>;
}

export class OnboardingService {
  constructor(
    private readonly store: Pick<OnboardingPersistence, 'read'>,
    private readonly index: Pick<RepoIntel, 'getIndexState'>,
    private readonly indexEnabled: boolean,
    private readonly generation?: GenerationPorts,
  ) {}

  async generate({ workspaceId, userId }: RequestContext, repoId: string) {
    const row = await this.store.read(workspaceId, userId, repoId);
    if (!row) throw new NotFoundError('Repository not found.');
    if (row.role === 'viewer') throw new AppError('forbidden', 'Tour generation requires workspace edit access.', 403);
    if (!this.generation) throw new AppError('onboarding_unavailable', 'Tour generation is unavailable.', 503);

    const { worker, branchHead, model } = this.generation;
    const scope = { workspaceId, repoId };
    if (row.attempt?.status === 'queued' || row.attempt?.status === 'running') {
      const active = await worker.enqueue(scope, userId, null);
      if (active) return active;
    }
    const { project } = row;
    let target: OnboardingTarget | null = null;
    const state = this.indexEnabled && project.clonePath ? await this.index.getIndexState(repoId) : null;
    const readiness = indexReadiness(state);
    if (state && (readiness === 'ready' || readiness === 'partial')) {
      const branchRevision = await withTimeout(branchHead(project, project.branch), 7_000).catch(() => null);
      if (branchRevision === state.lastIndexedSha) {
        target = {
          ...scope, branch: project.branch, revision: branchRevision, indexedFiles: state.filesIndexed,
          partial: readiness === 'partial', model: await model(workspaceId),
        };
      }
    }
    const attempt = await worker.enqueue(scope, userId, target);
    if (!attempt) throw new AppError('index_unavailable', 'Sync the repository and wait for its default branch index before generating a tour.', 409);
    return attempt;
  }

  async read({ workspaceId, userId }: RequestContext, repoId: string): Promise<OnboardingPage> {
    const row = await this.store.read(workspaceId, userId, repoId);
    if (!row) throw new NotFoundError('Repository not found.');

    const state = this.indexEnabled ? await this.index.getIndexState(repoId) : null;
    const readiness = indexReadiness(state);
    const attempt = row.attempt;

    return {
      can_generate: row.role === 'owner' || row.role === 'member',
      readiness,
      current_revision: state && (readiness === 'ready' || readiness === 'partial') ? state.lastIndexedSha : null,
      attempt: attempt && {
        id: attempt.id,
        status: attempt.status,
        queued_at: attempt.queuedAt.toISOString(),
        finished_at: attempt.finishedAt?.toISOString() ?? null,
      },
      saved: savedTour(row.saved),
    };
  }
}

function savedTour(row: { json: unknown; generatedAt: Date } | null): OnboardingPage['saved'] {
  if (!row) return null;
  const generated_at = row.generatedAt.toISOString();
  const parsed = OnboardingTour.safeParse(row.json);
  if (!parsed.success) return { status: 'regeneration_required', generated_at };
  return { status: 'ready', generated_at, tour: parsed.data };
}

function indexReadiness(state: IndexState | null): OnboardingPage['readiness'] {
  if (!state) return 'disabled';
  if (state.publishing) return 'publishing';
  if (state.status === 'failed') return 'failed';
  if (state.degraded || state.indexerVersion !== INDEXER_VERSION ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(state.lastIndexedSha)) return 'unavailable';
  if (state.status === 'full') return 'ready';
  if (state.status === 'partial') return 'partial';
  return 'unavailable';
}

import type { Container } from '../../platform/container.js';
import type { UnifiedDiff } from '@devdigest/shared';
import { parseUnifiedDiff } from '../../adapters/git/diff-parser.js';
import type * as schema from '../../db/schema.js';
import type { ReviewRepository, PullRow } from './repository.js';

export type ReviewDiffRevision = { baseSha: string; headSha: string; revisionSource: 'git-commits' | 'pr-snapshot' };

function commitSha(value: string | null): value is string {
  return !!value && /^(?:[\da-f]{40}|[\da-f]{64})$/i.test(value);
}

/**
 * Load the unified diff for a PR. Prefers a real `git diff base...head`; falls
 * back to assembling a synthetic unified diff from the persisted pr_files
 * patches (so the reviewer works even before a clone completes / in tests).
 */
export async function loadDiff(
  container: Container,
  repo: ReviewRepository,
  workspaceId: string,
  pull: PullRow,
  repoRow: typeof schema.repos.$inferSelect,
): Promise<UnifiedDiff> {
  return (await loadReviewDiff(container, repo, workspaceId, pull, repoRow)).diff;
}

export async function loadReviewDiff(
  container: Pick<Container, 'git'>,
  repo: Pick<ReviewRepository, 'getPrFileSnapshot'>,
  workspaceId: string,
  pull: PullRow,
  repoRow: Pick<typeof schema.repos.$inferSelect, 'owner' | 'name'>,
): Promise<{ diff: UnifiedDiff; revision?: ReviewDiffRevision }> {
  const { baseSha, headSha } = pull;
  const pinned = commitSha(baseSha) && commitSha(headSha);
  const gitDiff = async (base: string) => {
    try {
      const diff = await container.git.diff({ owner: repoRow.owner, name: repoRow.name }, base, headSha);
      if (diff.files.length) return diff;
    } catch {
      // A checkout may be missing the reviewed commits.
    }
    return undefined;
  };
  if (pinned) {
    const diff = await gitDiff(baseSha);
    if (diff) return { diff, revision: { baseSha, headSha, revisionSource: 'git-commits' } };
  } else {
    const diff = await gitDiff(pull.base);
    if (diff) return { diff };
  }
  const snapshot = await repo.getPrFileSnapshot(workspaceId, pull.id);
  const parts: string[] = [];
  for (const f of snapshot.files) {
    if (!f.patch) continue;
    parts.push(`diff --git a/${f.path} b/${f.path}`);
    parts.push(`--- a/${f.path}`);
    parts.push(`+++ b/${f.path}`);
    parts.push(f.patch);
  }
  const saved = parseUnifiedDiff(parts.join('\n'));
  if (pinned && saved.files.length && snapshot.baseSha === baseSha && snapshot.headSha === headSha) {
    return { diff: saved, revision: { baseSha, headSha, revisionSource: 'pr-snapshot' } };
  }
  const branchDiff = pinned && pull.base !== baseSha ? await gitDiff(pull.base) : undefined;
  return { diff: branchDiff ?? saved };
}

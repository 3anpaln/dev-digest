import { and, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import * as t from '../../../db/schema.js';
import type { Intent } from '@devdigest/shared';
import type { PullRow } from '../../../db/rows.js';

// ---- PR lookup (workspace-scoped) -----------------------------------------

export async function getPull(
  db: Db,
  workspaceId: string,
  prId: string,
): Promise<PullRow | undefined> {
  const [row] = await db
    .select()
    .from(t.pullRequests)
    .where(and(eq(t.pullRequests.workspaceId, workspaceId), eq(t.pullRequests.id, prId)));
  return row;
}

export async function getRepo(
  db: Db,
  repoId: string,
): Promise<typeof t.repos.$inferSelect | undefined> {
  const [row] = await db.select().from(t.repos).where(eq(t.repos.id, repoId));
  return row;
}

export async function getPrFiles(
  db: Db,
  prId: string,
): Promise<(typeof t.prFiles.$inferSelect)[]> {
  return db.select().from(t.prFiles).where(eq(t.prFiles.prId, prId));
}

export async function getPrFileSnapshot(db: Db, workspaceId: string, prId: string) {
  const rows = await db.select({
    baseSha: t.pullRequests.snapshotBaseSha, headSha: t.pullRequests.snapshotHeadSha,
    file: { path: t.prFiles.path, patch: t.prFiles.patch },
  }).from(t.pullRequests)
    .innerJoin(t.prFiles, eq(t.prFiles.prId, t.pullRequests.id))
    .where(and(eq(t.pullRequests.workspaceId, workspaceId), eq(t.pullRequests.id, prId)))
    .orderBy(t.prFiles.path, t.prFiles.id);
  return {
    baseSha: rows[0]?.baseSha,
    headSha: rows[0]?.headSha,
    files: rows.map(({ file }) => file),
  };
}

/**
 * Record the commit a review just ran against, so the PR list can derive
 * `reviewed` vs `needs_review` (head moved since the last review) vs `stale`.
 */
export async function markReviewed(db: Db, prId: string, sha: string): Promise<void> {
  await db
    .update(t.pullRequests)
    .set({ lastReviewedSha: sha })
    .where(eq(t.pullRequests.id, prId));
}

// ---- intent ---------------------------------------------------------------

export type IntentEvidence = NonNullable<typeof t.prIntent.$inferSelect.evidence>;

export async function upsertIntent(
  db: Db,
  pull: PullRow,
  intent: Intent,
  evidence: IntentEvidence,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(t.pullRequests)
      .where(and(eq(t.pullRequests.id, pull.id), eq(t.pullRequests.workspaceId, pull.workspaceId)))
      .for('update');
    if (!current || current.headSha !== pull.headSha || current.base !== pull.base
      || current.title !== pull.title || current.body !== pull.body) return false;

    const saved = await getIntent(tx, pull.id);
    if (saved?.evidence && saved.evidence.started_at >= evidence.started_at) return false;

    const values = {
      intent: intent.summary,
      inScope: intent.in_scope,
      outOfScope: intent.out_of_scope,
      evidence,
    };
    await tx.insert(t.prIntent).values({ prId: pull.id, ...values })
      .onConflictDoUpdate({ target: t.prIntent.prId, set: values });
    return true;
  });
}

export async function getIntent(db: Db, prId: string) {
  const [row] = await db.select().from(t.prIntent).where(eq(t.prIntent.prId, prId));
  return row;
}

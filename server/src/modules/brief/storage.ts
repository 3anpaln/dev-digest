import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { prBrief, prFiles, pullRequests, repos } from '../../db/schema.js';
import type { BriefScope, BriefSnapshotReader, BriefStore } from './ports.js';

function within({ workspaceId, prId }: BriefScope) {
  return and(eq(pullRequests.id, prId), eq(pullRequests.workspaceId, workspaceId));
}

function repository({ workspaceId }: BriefScope) {
  return and(eq(pullRequests.repoId, repos.id), eq(repos.workspaceId, workspaceId));
}

export function briefStorage(db: Db): BriefStore & BriefSnapshotReader {
  return {
    async read(scope) {
      const [row] = await db.select({
        base_sha: pullRequests.baseSha,
        head_sha: pullRequests.headSha,
        json: prBrief.json,
      }).from(pullRequests)
        .innerJoin(repos, repository(scope))
        .leftJoin(prBrief, eq(prBrief.prId, pullRequests.id))
        .where(within(scope));
      if (!row) return undefined;
      const { json, ...revision } = row;
      return { revision, json };
    },
    async snapshot(scope) {
      return db.transaction(async (tx) => {
        const [row] = await tx.select({
          pull: pullRequests,
          repo: { owner: repos.owner, name: repos.name },
        }).from(pullRequests).innerJoin(repos, repository(scope)).where(within(scope));
        if (!row) return undefined;
        const { pull } = row;
        const verified = !!pull.baseSha && pull.baseSha === pull.snapshotBaseSha && pull.headSha === pull.snapshotHeadSha;
        const files = verified ? await tx.select().from(prFiles).where(eq(prFiles.prId, pull.id)) : [];
        return {
          ...row,
          verified,
          complete: verified && new Set(files.map(({ path }) => path)).size === pull.filesCount,
          files: files.map(({ path, additions, deletions, patch, status, blobOwner, blobRepo, blobRevision }) => ({
            path, additions, deletions, patch, status,
            blob: blobOwner && blobRepo && blobRevision
              ? { owner: blobOwner, repo: blobRepo, revision: blobRevision } : null,
          })),
        };
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    },
    async publish(scope, brief, eligible) {
      return db.transaction(async (tx) => {
        const [row] = await tx.select({ id: pullRequests.id }).from(pullRequests)
          .innerJoin(repos, repository(scope))
          .where(and(within(scope), eq(pullRequests.baseSha, brief.base_sha), eq(pullRequests.headSha, brief.head_sha)))
          .for('update', { of: pullRequests });
        if (!row || !eligible()) return false;
        await tx.insert(prBrief).values({ prId: row.id, json: brief })
          .onConflictDoUpdate({ target: prBrief.prId, set: { json: brief } });
        return true;
      });
    },
  };
}

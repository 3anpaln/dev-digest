import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { pullRequests, repos } from '../../db/schema.js';

export async function findImportedPull(db: Db, workspaceId: string, repoId: string, number: number) {
  const [pull] = await db.select({ id: pullRequests.id })
    .from(pullRequests)
    .innerJoin(repos, and(eq(repos.id, pullRequests.repoId), eq(repos.workspaceId, workspaceId)))
    .where(and(
      eq(pullRequests.workspaceId, workspaceId),
      eq(pullRequests.repoId, repoId),
      eq(pullRequests.number, number),
    ));
  return pull;
}

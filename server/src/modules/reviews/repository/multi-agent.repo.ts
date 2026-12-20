import { and, asc, desc, eq, gte, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../../../db/client.js';
import { agentRuns, findings, multiAgentRuns, pullRequests, repos, reviews, runTraces } from '../../../db/schema.js';

export async function createGroup(db: Db, workspaceId: string, prId: string) {
  const [parent] = await db.insert(multiAgentRuns).values({ workspaceId, prId })
    .returning({ id: multiAgentRuns.id });
  return parent!.id;
}

export function successfulHistory(
  db: Db, workspaceId: string, agent: { id: string; provider: string; model: string },
  since: Date, limit: number,
) {
  return db.select({
    id: agentRuns.id,
    duration: agentRuns.durationMs,
    log: sql<unknown>`${runTraces.trace}->'log'`,
  }).from(agentRuns)
    .leftJoin(runTraces, eq(runTraces.runId, agentRuns.id))
    .where(and(
      eq(agentRuns.workspaceId, workspaceId),
      eq(agentRuns.agentId, agent.id),
      eq(agentRuns.provider, agent.provider),
      eq(agentRuns.model, agent.model),
      eq(agentRuns.status, 'done'),
      gte(agentRuns.ranAt, since),
    )).orderBy(desc(agentRuns.ranAt), desc(agentRuns.id)).limit(limit);
}

export function groupRows(db: Db, workspaceId: string, groupId: string) {
  return db.select({
    parent: multiAgentRuns,
    number: pullRequests.number,
    repoId: pullRequests.repoId,
    run: agentRuns,
    finding: findings,
    log: sql<unknown>`${runTraces.trace}->'log'`,
  }).from(multiAgentRuns)
    .innerJoin(pullRequests, and(
      eq(pullRequests.id, multiAgentRuns.prId), eq(pullRequests.workspaceId, workspaceId),
    ))
    .innerJoin(repos, and(eq(repos.id, pullRequests.repoId), eq(repos.workspaceId, workspaceId)))
    .leftJoin(agentRuns, and(
      eq(agentRuns.multiAgentRunId, multiAgentRuns.id),
      eq(agentRuns.workspaceId, workspaceId),
      eq(agentRuns.prId, pullRequests.id),
    ))
    .leftJoin(runTraces, eq(runTraces.runId, agentRuns.id))
    .leftJoin(reviews, and(
      eq(reviews.runId, agentRuns.id), eq(reviews.workspaceId, workspaceId),
      eq(reviews.prId, pullRequests.id), eq(reviews.kind, 'review'),
    ))
    .leftJoin(findings, eq(findings.reviewId, reviews.id))
    .where(and(eq(multiAgentRuns.workspaceId, workspaceId), eq(multiAgentRuns.id, groupId)))
    .orderBy(asc(agentRuns.ranAt), asc(agentRuns.id), asc(findings.id));
}

export function listGroups(db: Db, workspaceId: string, limit: number, cursor?: string) {
  const anchor = alias(multiAgentRuns, 'history_anchor');
  const before = cursor === undefined ? undefined : sql`
    (${multiAgentRuns.ranAt}, ${multiAgentRuns.id}) < (${
      db.select({ ranAt: anchor.ranAt, id: anchor.id }).from(anchor)
        .where(and(eq(anchor.workspaceId, workspaceId), eq(anchor.id, cursor)))
    })`;

  return db.select({
    id: multiAgentRuns.id,
    pr_number: pullRequests.number,
    pr_title: pullRequests.title,
    repo_full_name: repos.fullName,
    ranAt: multiAgentRuns.ranAt,
  }).from(multiAgentRuns)
    .innerJoin(pullRequests, and(eq(pullRequests.id, multiAgentRuns.prId), eq(pullRequests.workspaceId, workspaceId)))
    .innerJoin(repos, and(eq(repos.id, pullRequests.repoId), eq(repos.workspaceId, workspaceId)))
    .where(and(eq(multiAgentRuns.workspaceId, workspaceId), before))
    .orderBy(desc(multiAgentRuns.ranAt), desc(multiAgentRuns.id))
    .limit(limit);
}

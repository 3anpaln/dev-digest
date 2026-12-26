import { and, eq, gte, isNull, lt, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../../db/client.js';
import {
  agentRuns, agents, ciInstallations, ciRuns, findings, pullRequests, repos,
  reviews, runTraces, workspaceMembers,
} from '../../db/schema.js';
import { memberForRun, runWorkspaceScope } from '../_shared/run-access.js';
import { loggedCost } from '../_shared/run-cost.js';
import type { PerformanceReader } from './performance.js';

export function agentPerformanceReader(db: Db): PerformanceReader {
  return ({ userId, workspaceId, agentId, start, end }) => db.transaction(async (tx) => {
    const catalog = await tx.select({ id: agents.id, name: agents.name })
      .from(agents)
      .innerJoin(workspaceMembers, and(
        eq(workspaceMembers.workspaceId, agents.workspaceId),
        eq(workspaceMembers.userId, userId),
      ))
      .where(and(eq(agents.workspaceId, workspaceId), agentId ? eq(agents.id, agentId) : undefined));

    const launchAgent = alias(agents, 'performance_launch_agent');
    const scoped = tx.$with('performance_runs').as(tx.select({
      id: agentRuns.id,
      agentId: agentRuns.agentId,
      launchAgentId: sql<string | null>`case when ${launchAgent.workspaceId} is null
        or ${launchAgent.workspaceId} = ${workspaceId} then ${agentRuns.launchAgentId} end`.as('scoped_launch_id'),
      launchAgentName: agentRuns.launchAgentName,
      ranAt: agentRuns.ranAt,
      source: agentRuns.source,
      model: agentRuns.model,
      provider: agentRuns.provider,
      durationMs: agentRuns.durationMs,
    }).from(agentRuns)
      .innerJoin(workspaceMembers, memberForRun(userId))
      .leftJoin(pullRequests, eq(pullRequests.id, agentRuns.prId))
      .leftJoin(repos, eq(repos.id, pullRequests.repoId))
      .leftJoin(launchAgent, eq(launchAgent.id, agentRuns.launchAgentId))
      .where(and(
        runWorkspaceScope(workspaceId),
        gte(agentRuns.ranAt, start),
        lt(agentRuns.ranAt, end),
        agentId ? or(
          and(eq(agentRuns.agentId, agentId), sql`exists (
            select 1 from ${agents} where ${agents.id} = ${agentId} and ${agents.workspaceId} = ${workspaceId}
          )`),
          and(isNull(agentRuns.agentId), eq(agentRuns.launchAgentId, agentId),
            or(isNull(launchAgent.id), eq(launchAgent.workspaceId, workspaceId))),
        ) : undefined,
      )));

    const decisions = tx.$with('performance_decisions').as(tx.select({
      runId: scoped.id,
      accepted: sql<number>`count(*) filter (where ${findings.acceptedAt} is not null)`.mapWith(Number).as('accepted'),
      dismissed: sql<number>`count(*) filter (where ${findings.dismissedAt} is not null
        and ${findings.acceptedAt} is null)`.mapWith(Number).as('dismissed'),
    }).from(scoped)
      .innerJoin(reviews, and(eq(reviews.runId, scoped.id), eq(reviews.workspaceId, workspaceId)))
      .innerJoin(pullRequests, and(eq(pullRequests.id, reviews.prId), eq(pullRequests.workspaceId, workspaceId)))
      .innerJoin(repos, and(eq(repos.id, pullRequests.repoId), eq(repos.workspaceId, workspaceId)))
      .innerJoin(findings, eq(findings.reviewId, reviews.id))
      .groupBy(scoped.id));

    const ciCosts = tx.$with('performance_ci_costs').as(tx.select({
      runId: scoped.id,
      cost: sql<number | null>`case when min(${ciRuns.costUsd}) = max(${ciRuns.costUsd})
        then min(${ciRuns.costUsd}) end`.as('ci_cost'),
    }).from(scoped)
      .innerJoin(ciRuns, eq(ciRuns.agentRunId, scoped.id))
      .leftJoin(ciInstallations, eq(ciInstallations.id, ciRuns.ciInstallationId))
      .where(and(
        eq(scoped.source, 'ci'),
        or(isNull(ciRuns.ciInstallationId), eq(ciInstallations.workspaceId, workspaceId)),
        gte(ciRuns.costUsd, 0),
        sql`${ciRuns.costUsd} < 'Infinity'::double precision`,
      )).groupBy(scoped.id));

    const runs = await tx.with(scoped, decisions, ciCosts).select({
      id: scoped.id,
      agentId: scoped.agentId,
      launchAgentId: scoped.launchAgentId,
      launchAgentName: scoped.launchAgentName,
      ranAt: scoped.ranAt,
      source: scoped.source,
      provider: scoped.provider,
      model: scoped.model,
      durationMs: scoped.durationMs,
      accepted: decisions.accepted,
      dismissed: decisions.dismissed,
      ciCost: ciCosts.cost,
      log: sql`${runTraces.trace} -> 'log'`,
    }).from(scoped)
      .leftJoin(decisions, eq(decisions.runId, scoped.id))
      .leftJoin(ciCosts, eq(ciCosts.runId, scoped.id))
      .leftJoin(runTraces, and(eq(runTraces.runId, scoped.id), eq(scoped.source, 'local')));

    return {
      agents: catalog,
      runs: runs.map(({ id, source, log, ciCost, accepted, dismissed, ...run }) => ({
        ...run,
        accepted: accepted ?? 0,
        dismissed: dismissed ?? 0,
        costUsd: source === 'ci' ? ciCost : loggedCost(log, id),
      })),
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

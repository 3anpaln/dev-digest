import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import * as t from '../../../db/schema.js';
import type { RunSkill, RunSummary, RunTrace } from '@devdigest/shared';
import type { ReviewUsage } from '../model-usage.js';
import { loggedCost } from '../../pulls/latest-run.js';

// ---- in-flight / history --------------------------------------------------

/** In-flight runs for a PR (status='running') — the server-side source of
 *  truth for "which agents are running now". Joined with the agent name. */
export async function activeRunsForPull(
  db: Db,
  workspaceId: string,
  prId: string,
): Promise<{ run_id: string; agent_id: string | null; agent_name: string | null; ran_at: string | null }[]> {
  const rows = await db
    .select({
      id: t.agentRuns.id,
      agentId: t.agentRuns.agentId,
      ranAt: t.agentRuns.ranAt,
      agentName: t.agents.name,
    })
    .from(t.agentRuns)
    .leftJoin(t.agents, eq(t.agents.id, t.agentRuns.agentId))
    .where(
      and(
        eq(t.agentRuns.workspaceId, workspaceId),
        eq(t.agentRuns.prId, prId),
        eq(t.agentRuns.status, 'running'),
      ),
    );
  return rows.map((r) => ({
    run_id: r.id,
    agent_id: r.agentId,
    agent_name: r.agentName ?? null,
    ran_at: r.ranAt ? r.ranAt.toISOString() : null,
  }));
}

/** All runs for a PR (any status), newest first — the PR run history. */
export async function listRunsForPull(
  db: Db,
  workspaceId: string,
  userId: string,
  prId: string,
): Promise<RunSummary[]> {
  const rows = await db
    .select({ run: t.agentRuns, agentName: t.agents.name, log: sql`${t.runTraces.trace} -> ${'log'}::text` })
    .from(t.agentRuns)
    .innerJoin(t.workspaceMembers, memberForRun(userId))
    .innerJoin(t.pullRequests, eq(t.pullRequests.id, t.agentRuns.prId))
    .innerJoin(t.repos, eq(t.repos.id, t.pullRequests.repoId))
    .leftJoin(t.agents, eq(t.agents.id, t.agentRuns.agentId))
    .leftJoin(t.runTraces, eq(t.runTraces.runId, t.agentRuns.id))
    .where(and(eq(t.agentRuns.prId, prId), runWorkspaceScope(workspaceId)))
    .orderBy(desc(t.agentRuns.ranAt));
  return rows.map(({ run, agentName, log }) => ({
    run_id: run.id,
    agent_id: run.agentId,
    agent_name: agentName ?? null,
    provider: run.provider,
    model: run.model,
    status: run.status,
    error: run.error,
    duration_ms: run.durationMs,
    tokens_in: run.tokensIn,
    tokens_out: run.tokensOut,
    cost_usd: run.status === 'running' ? null : loggedCost(log, run.id),
    findings_count: run.findingsCount,
    grounding: run.grounding,
    ran_at: run.ranAt ? run.ranAt.toISOString() : null,
    score: run.score,
    blockers: run.blockers,
  }));
}

/**
 * Delete one agent run (+ its trace via FK cascade) AND the review it produced.
 * Workspace-scoped. `reviews.run_id` has no FK to `agent_runs`, so the review
 * (and its findings, which DO cascade from `reviews`) must be removed explicitly
 * here — otherwise deleting a run from the timeline leaves its findings orphaned
 * in the Review Runs list below.
 */
export async function deleteAgentRun(
  db: Db,
  workspaceId: string,
  runId: string,
): Promise<boolean> {
  await db
    .delete(t.reviews)
    .where(and(eq(t.reviews.runId, runId), eq(t.reviews.workspaceId, workspaceId)));
  const rows = await db
    .delete(t.agentRuns)
    .where(and(eq(t.agentRuns.id, runId), eq(t.agentRuns.workspaceId, workspaceId)))
    .returning({ id: t.agentRuns.id });
  return rows.length > 0;
}

/** Mark a still-running run as cancelled (no-op if it already finished). */
export async function cancelRunIfRunning(db: Db, workspaceId: string, runId: string): Promise<boolean> {
  const rows = await db
    .update(t.agentRuns)
    .set({ status: 'cancelled' })
    .where(and(eq(t.agentRuns.id, runId), eq(t.agentRuns.workspaceId, workspaceId), eq(t.agentRuns.status, 'running')))
    .returning({ id: t.agentRuns.id });
  return rows.length > 0;
}

/** On boot: any run still 'running' is orphaned (its process died / restarted),
 *  so mark it failed. Prevents permanently stuck "running" runs in the UI. */
export async function reapStaleRunningRuns(db: Db): Promise<number> {
  const rows = await db
    .update(t.agentRuns)
    .set({ status: 'failed' })
    .where(eq(t.agentRuns.status, 'running'))
    .returning({ id: t.agentRuns.id });
  return rows.length;
}

// ---- observability: agent_runs + run_traces -------------------------------

/** Create an agent_runs row in `running` state; returns its id (= the runId). */
export async function createAgentRun(
  db: Db,
  values: {
    workspaceId: string;
    agentId: string | null;
    prId: string;
    provider: string | null;
    model: string | null;
    skillSnapshot?: RunSkill[];
    multiAgentRunId?: string;
    launchAgentId?: string;
    launchAgentName?: string;
  },
): Promise<string> {
  return db.transaction(async (tx) => {
    const { skillSnapshot, ...run } = values;
    const [row] = await tx.insert(t.agentRuns).values({ ...run, status: 'running', source: 'local' })
      .returning({ id: t.agentRuns.id });
    if (skillSnapshot?.length) {
      await tx.insert(t.runTraces).values({ runId: row!.id, trace: { pending: true, skill_snapshot: skillSnapshot } });
    }
    return row!.id;
  });
}

export async function completeAgentRun(
  db: Db,
  runId: string,
  values: {
    status: 'done' | 'failed' | 'cancelled';
    durationMs: number;
    tokensIn: number;
    tokensOut: number;
    findingsCount: number;
    grounding: string;
    /** Review score (0-100); null on failed/cancelled runs. */
    score?: number | null;
    /** Findings that tripped the agent's gate; 0 on failed/cancelled runs. */
    blockers?: number | null;
    /** Failure reason (status='failed') / cancellation note. Null clears it. */
    error?: string | null;
  },
): Promise<boolean> {
  const rows = await db
    .update(t.agentRuns)
    .set({
      status: values.status,
      durationMs: values.durationMs,
      tokensIn: values.tokensIn,
      tokensOut: values.tokensOut,
      findingsCount: values.findingsCount,
      grounding: values.grounding,
      score: values.score ?? null,
      blockers: values.blockers ?? null,
      error: values.error ?? null,
    })
    .where(and(
      eq(t.agentRuns.id, runId),
      values.status === 'cancelled'
        ? inArray(t.agentRuns.status, ['running', 'cancelled'])
        : eq(t.agentRuns.status, 'running'),
    ))
    .returning({ id: t.agentRuns.id });
  return rows.length > 0;
}

/** Persist the WHOLE run log as ONE document. PK = runId → agent_runs. */
export async function saveRunTrace(
  db: Db, runId: string, trace: RunTrace & { usage_summary?: ReviewUsage }, firstDispatchAt?: string,
): Promise<void> {
  const doc = firstDispatchAt ? { ...trace, first_dispatch_at: firstDispatchAt } : trace;
  try {
    await db
      .insert(t.runTraces)
      .values({ runId, trace: doc })
      .onConflictDoUpdate({
        target: t.runTraces.runId,
        set: { trace: sql`(${t.runTraces.trace} - 'pending') || excluded.trace` },
      });
  } catch {
    // Drizzle includes bound parameters in query errors. The trace can contain repository text.
    throw new Error('Could not persist the run trace.');
  }
}

export async function recordSkillDispatch(db: Db, runId: string, at: string): Promise<void> {
  await db.update(t.runTraces)
    .set({ trace: sql`${t.runTraces.trace} || ${JSON.stringify({ first_dispatch_at: at })}::jsonb` })
    .where(eq(t.runTraces.runId, runId));
}

function runWorkspaceScope(workspaceId: string) {
  return and(
    eq(t.agentRuns.workspaceId, workspaceId),
    or(isNull(t.agentRuns.prId), and(eq(t.pullRequests.workspaceId, workspaceId), eq(t.repos.workspaceId, workspaceId))),
  );
}

function memberForRun(userId: string) {
  return and(eq(t.workspaceMembers.workspaceId, t.agentRuns.workspaceId), eq(t.workspaceMembers.userId, userId));
}

export async function canReadRunEvents(db: Db, workspaceId: string, userId: string, runId: string): Promise<boolean> {
  const [run] = await db.select({ id: t.agentRuns.id })
    .from(t.agentRuns)
    .innerJoin(t.workspaceMembers, memberForRun(userId))
    .leftJoin(t.pullRequests, eq(t.pullRequests.id, t.agentRuns.prId))
    .leftJoin(t.repos, eq(t.repos.id, t.pullRequests.repoId))
    .where(and(eq(t.agentRuns.id, runId), runWorkspaceScope(workspaceId)));
  return !!run;
}

/** A trace inherits its workspace from its required run, even after its PR is deleted. */
export async function getRunTrace(db: Db, workspaceId: string, userId: string, runId: string): Promise<RunTrace | undefined> {
  const [row] = await db.select({ trace: sql`${t.runTraces.trace} - 'skill_snapshot' - 'first_dispatch_at' - 'usage_summary'` })
    .from(t.runTraces)
    .innerJoin(t.agentRuns, eq(t.agentRuns.id, t.runTraces.runId))
    .innerJoin(t.workspaceMembers, memberForRun(userId))
    .leftJoin(t.pullRequests, eq(t.pullRequests.id, t.agentRuns.prId))
    .leftJoin(t.repos, eq(t.repos.id, t.pullRequests.repoId))
    .where(and(
      eq(t.runTraces.runId, runId),
      runWorkspaceScope(workspaceId),
      sql`not (${t.runTraces.trace} ? 'pending')`,
    ));
  return row ? (row.trace as RunTrace) : undefined;
}

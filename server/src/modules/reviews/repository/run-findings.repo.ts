import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { Severity } from '@devdigest/shared';
import type { Db } from '../../../db/client.js';
import { agentRuns, findings, pullRequests, repos, reviews, runTraces } from '../../../db/schema.js';
import type { RunFindingRead, RunFindingSelection } from '../run-findings.js';
import type { ReviewUsage } from '../model-usage.js';

const fields = {
  id: findings.id,
  severity: sql<Severity>`${findings.severity}`,
  title: findings.title,
  file: findings.file,
  start_line: findings.startLine,
  end_line: findings.endLine,
};

const findingRanks = { CRITICAL: 1, WARNING: 2, SUGGESTION: 3 } as const;
const severityRank = sql<number>`case ${findings.severity}
  when 'CRITICAL' then ${findingRanks.CRITICAL}::int
  when 'WARNING' then ${findingRanks.WARNING}::int
  when 'SUGGESTION' then ${findingRanks.SUGGESTION}::int
end`;

export async function readRunFindings(
  db: Db, workspaceId: string, runId: string, selection: RunFindingSelection,
): Promise<RunFindingRead> {
  return db.transaction(async (tx) => {
    const [run] = await tx.select({
      status: agentRuns.status, prId: agentRuns.prId, repoId: repos.id,
    }).from(agentRuns)
      .leftJoin(pullRequests, and(eq(pullRequests.id, agentRuns.prId), eq(pullRequests.workspaceId, workspaceId)))
      .leftJoin(repos, and(eq(repos.id, pullRequests.repoId), eq(repos.workspaceId, workspaceId)))
      .where(and(eq(agentRuns.id, runId), eq(agentRuns.workspaceId, workspaceId)));
    if (!run || (run.prId !== null && run.repoId === null)) return { status: 'not_found' };
    if (run.status === 'running' || run.status === 'failed' || run.status === 'cancelled') {
      return { status: run.status };
    }
    if (run.status !== 'done' || !run.prId) return { status: 'results_unavailable' };

    const [review] = await tx.select({
      id: reviews.id, verdict: reviews.verdict,
      usage: sql<ReviewUsage | null>`${runTraces.trace}->'usage_summary'`,
      legacy: sql<{ model?: string; tokens_in?: number; tokens_out?: number; requests: number } | null>`
        case when ${runTraces.trace} is not null and not (${runTraces.trace} ? 'usage_summary') then
          jsonb_strip_nulls(jsonb_build_object(
            'model', left(${runTraces.trace}#>>'{config,model}', 200),
            'tokens_in', ${runTraces.trace}#>'{stats,tokens_in}',
            'tokens_out', ${runTraces.trace}#>'{stats,tokens_out}',
            'requests', (select count(distinct attempt.value) from jsonb_path_query(
              ${runTraces.trace}, '$.log[*] ? (@.msg == "Model attempt usage").usage.attempt_id'
            ) as attempt(value))
          ))
        end`,
    })
      .from(reviews)
      .leftJoin(runTraces, eq(runTraces.runId, reviews.runId))
      .where(and(
        eq(reviews.workspaceId, workspaceId), eq(reviews.prId, run.prId),
        eq(reviews.runId, runId), eq(reviews.kind, 'review'),
      ))
      .orderBy(desc(reviews.createdAt), desc(reviews.id))
      .limit(1);
    if (!review) return { status: 'results_unavailable' };
    const legacy = review.legacy;
    const usage: ReviewUsage | undefined = review.usage ?? (legacy && (
      legacy.requests > 0 || Boolean(legacy.tokens_in || legacy.tokens_out)
    ) ? {
      partial: true,
      review: {
        ...(legacy.model && { model: legacy.model }),
        ...(legacy.requests > 0 && { requests: legacy.requests }),
        ...(legacy.tokens_in !== undefined && { tokens_in: legacy.tokens_in }),
        ...(legacy.tokens_out !== undefined && { tokens_out: legacy.tokens_out }),
        outcome: 'succeeded', costs: { provider_usd: 0, estimated_usd: 0 },
      },
    } : undefined);
    const base = { status: 'done' as const, verdict: review.verdict, ...(usage && { usage }) };

    const belongsToReview = and(eq(findings.reviewId, review.id), inArray(findings.severity, Severity.options));
    const totals = (await tx.select({
      critical: sql<number>`count(*) filter (where ${findings.severity} = 'CRITICAL')`.mapWith(Number),
      warning: sql<number>`count(*) filter (where ${findings.severity} = 'WARNING')`.mapWith(Number),
      suggestion: sql<number>`count(*) filter (where ${findings.severity} = 'SUGGESTION')`.mapWith(Number),
    }).from(findings).where(belongsToReview))[0]!;

    if ('findingId' in selection) {
      const [finding] = await tx.select({ ...fields, rationale: findings.rationale, suggestion: findings.suggestion })
        .from(findings)
        .where(and(belongsToReview, eq(findings.id, selection.findingId)));
      return finding
        ? { ...base, counts: totals, findings: [finding], hasMore: false }
        : { status: 'finding_not_found' };
    }

    const { severity, after, limit } = selection;
    const rows = await tx.select(fields)
      .from(findings)
      .where(and(
        belongsToReview,
        severity ? eq(findings.severity, severity) : undefined,
        after ? sql`(${severityRank}, ${findings.id}) > (${findingRanks[after.severity]}, ${after.id}::uuid)` : undefined,
      ))
      .orderBy(asc(severityRank), asc(findings.id))
      .limit(limit + 1);
    return {
      ...base, counts: totals,
      findings: rows.slice(0, limit), hasMore: rows.length > limit,
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

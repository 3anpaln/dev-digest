import { AttemptUsage } from '@devdigest/shared';

export function loggedCost(log: unknown, runId?: string): number | null {
  if (!Array.isArray(log)) return null;
  const attempts = new Map<string, number>();
  let total = 0;
  for (const line of log) {
    if (!line || typeof line !== 'object' || !('usage' in line)) continue;
    const usage = AttemptUsage.safeParse(line.usage);
    if (!usage.success || usage.data.cost_usd === null) return null;
    const { attempt_id, cost_usd } = usage.data;
    const previous = attempts.get(attempt_id);
    if (previous !== undefined) {
      if (previous !== cost_usd) {
        console.warn('Conflicting costs for a review attempt', {
          runId, attemptId: attempt_id, previousCostUsd: previous, costUsd: cost_usd,
        });
        return null;
      }
      continue;
    }
    attempts.set(attempt_id, cost_usd);
    total += cost_usd;
  }
  return attempts.size && Number.isFinite(total) ? total : null;
}

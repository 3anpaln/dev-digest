import { and, eq, inArray, sql } from 'drizzle-orm';
import type { PrListItem } from '@devdigest/shared';
import type { Db } from '../../db/client.js';
import { agentRuns, runTraces } from '../../db/schema.js';

import { loggedCost } from '../_shared/run-cost.js';
export { loggedCost } from '../_shared/run-cost.js';

export async function reviewCostsForPulls(db: Db, workspaceId: string, prIds: string[]) {
  const totals = new Map<string, NonNullable<PrListItem['review_cost']>>();
  if (!prIds.length) return totals;

  // A trace inherits its workspace from its run through the run_id foreign key.
  // Read status and trace in the same PostgreSQL statement so the aggregation
  // below uses one snapshot, even if a run commits while we sum the rows.
  const rows = await db.select({
    runId: agentRuns.id,
    prId: agentRuns.prId,
    status: agentRuns.status,
    log: sql`${runTraces.trace} -> ${'log'}::text`,
  }).from(agentRuns)
    .leftJoin(runTraces, eq(runTraces.runId, agentRuns.id))
    .where(and(eq(agentRuns.workspaceId, workspaceId), inArray(agentRuns.prId, prIds)));
  for (const { runId, prId, status, log } of rows) {
    if (prId === null) continue;
    const total = totals.get(prId) ?? { running: false, cost_usd: 0 };
    const running = status === 'running';
    const cost = running ? null : loggedCost(log, runId);
    const sum = total.cost_usd === null || cost === null ? null : total.cost_usd + cost;
    total.running ||= running;
    total.cost_usd = sum !== null && Number.isFinite(sum) ? sum : null;
    totals.set(prId, total);
  }
  return totals;
}

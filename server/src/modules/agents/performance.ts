export type PerformanceRange =
  | { mode: '1d' | '30d' }
  | { mode: 'custom'; start: string; end: string };

interface PerformanceSelection {
  workspaceId: string;
  userId: string;
  agentId?: string;
}

interface AgentIdentity {
  id: string;
  name: string;
}

export interface PerformanceRun {
  agentId: string | null;
  launchAgentId: string | null;
  launchAgentName: string | null;
  ranAt: Date;
  provider: string | null;
  model: string | null;
  durationMs: number | null;
  costUsd: number | null;
  accepted: number;
  dismissed: number;
}

export type PerformanceReader = (
  selection: PerformanceSelection & { start: Date; end: Date },
) => Promise<{ agents: AgentIdentity[]; runs: PerformanceRun[] }>;

export function performancePeriod(range: PerformanceRange, now: Date) {
  if (range.mode === 'custom') {
    return { start: new Date(range.start), end: new Date(range.end) };
  }
  const days = range.mode === '1d' ? 1 : 30;
  return { start: new Date(now.getTime() - days * 86_400_000), end: now };
}

function agentTotals(id: string | null, name: string | null, detailId: string | null) {
  return {
    key: id ?? 'unknown', id, name, detailId,
    runs: 0, pricedRuns: 0, cost: 0, timedRuns: 0, duration: 0,
    accepted: 0, dismissed: 0, lastRun: null as Date | null,
  };
}

function average(total: number, count: number) {
  return count === 0 ? null : total / count;
}

export async function readAgentPerformance(
  read: PerformanceReader,
  selection: PerformanceSelection,
  range: PerformanceRange,
  now = new Date(),
) {
  const period = performancePeriod(range, now);
  const { agents, runs } = await read({ ...selection, ...period });
  const catalog = new Map(agents.map((agent) => [agent.id, agent]));
  const rows = new Map(agents.map(({ id, name }) => [id, agentTotals(id, name, id)]));
  const models = new Map<string, { key: string; label: string | null; value: number }>();
  let accepted = 0;
  let dismissed = 0;
  let pricedRuns = 0;
  let cost = 0;

  for (const run of runs) {
    const current = run.agentId ? catalog.get(run.agentId) : undefined;
    const historicalId = run.agentId === null ? run.launchAgentId : null;
    const key = current?.id ?? historicalId ?? 'unknown';
    const row = rows.get(key) ?? agentTotals(historicalId, historicalId ? run.launchAgentName : null, null);
    rows.set(key, row);
    row.runs++;
    row.accepted += run.accepted;
    row.dismissed += run.dismissed;
    accepted += run.accepted;
    dismissed += run.dismissed;
    if (row.lastRun === null || run.ranAt > row.lastRun) {
      row.lastRun = run.ranAt;
      if (row.detailId === null && historicalId && run.launchAgentName) row.name = run.launchAgentName;
    }
    if (run.durationMs !== null && run.durationMs >= 0) {
      row.timedRuns++;
      row.duration += run.durationMs;
    }
    if (run.costUsd !== null) {
      row.pricedRuns++;
      row.cost += run.costUsd;
      pricedRuns++;
      cost += run.costUsd;
      const modelKey = run.model ? JSON.stringify([run.provider, run.model]) : 'unknown';
      const label = run.model && run.provider ? `${run.provider} / ${run.model}` : run.model;
      const bucket = models.get(modelKey) ?? { key: modelKey, label, value: 0 };
      bucket.value += run.costUsd;
      models.set(modelKey, bucket);
    }
  }

  const ordered = [...rows.values()].sort((a, b) =>
    b.runs - a.runs || (a.name ?? '').localeCompare(b.name ?? '', 'en') || a.key.localeCompare(b.key, 'en'),
  );
  const mostActive = ordered.find((row) => row.runs > 0 && row.id !== null);

  return {
    period: { start: period.start.toISOString(), end: period.end.toISOString() },
    summary: {
      runs: runs.length,
      priced_runs: pricedRuns,
      total_cost_usd: pricedRuns ? cost : null,
      accepted,
      dismissed,
      decisions: accepted + dismissed,
      avg_accept_rate: average(accepted, accepted + dismissed),
      most_active_agent: mostActive?.key ?? null,
    },
    agents: ordered.map((row) => ({
      key: row.key,
      agent_id: row.id,
      agent_name: row.name,
      detail_agent_id: row.detailId,
      runs: row.runs,
      priced_runs: row.pricedRuns,
      accepted: row.accepted,
      dismissed: row.dismissed,
      decisions: row.accepted + row.dismissed,
      accept_rate: average(row.accepted, row.accepted + row.dismissed),
      total_cost_usd: row.pricedRuns ? row.cost : null,
      avg_cost_usd: average(row.cost, row.pricedRuns),
      avg_latency_ms: average(row.duration, row.timedRuns),
      last_run_at: row.lastRun?.toISOString() ?? null,
    })),
    cost_by_agent: ordered.filter((row) => row.pricedRuns > 0)
      .map((row) => ({ key: row.key, label: row.name, value: row.cost })),
    cost_by_model: [...models.values()].sort((a, b) => b.value - a.value || a.key.localeCompare(b.key, 'en')),
  };
}

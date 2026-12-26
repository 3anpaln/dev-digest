import { describe, expect, it, vi } from 'vitest';
import { AgentPerf, AgentPerformanceRange } from '@devdigest/shared';
import {
  performancePeriod, readAgentPerformance, type PerformanceReader, type PerformanceRun,
} from '../src/modules/agents/performance.js';

const general = { id: 'c6d3b77e-5ee1-4211-b417-c8d40f725af9', name: 'General' };
const security = { id: 'cad86879-5ff6-4f25-80e1-702f749fc6ab', name: 'Security' };
const now = new Date('2025-03-10T00:00:00Z');
const scope = { workspaceId: 'workspace', userId: 'member' };

function run(agentId: string | null, fields: Partial<PerformanceRun>): PerformanceRun {
  return {
    agentId, launchAgentId: null, launchAgentName: null, ranAt: now,
    model: null, provider: null, durationMs: null, costUsd: null, accepted: 0, dismissed: 0,
    ...fields,
  };
}

describe('shared Agent Performance aggregation', () => {
  it('resolves rolling ranges and rejects malformed or reversed custom bounds', async () => {
    expect(performancePeriod({ mode: '1d' }, now).start.toISOString()).toBe('2025-03-09T00:00:00.000Z');
    const read = vi.fn<PerformanceReader>().mockResolvedValue({ agents: [], runs: [] });
    await readAgentPerformance(read, scope, { mode: '30d' }, now);
    expect(read).toHaveBeenCalledWith({ ...scope, start: new Date('2025-02-08T00:00:00Z'), end: now });
    const start = '2025-03-09T05:00:00.000Z';
    expect(AgentPerformanceRange.safeParse({ mode: 'custom', start, end: '2025-03-10T04:00:00.000Z' }).success).toBe(true);
    expect(AgentPerformanceRange.safeParse({ mode: 'custom', start, end: start }).success).toBe(false);
    expect(AgentPerformanceRange.safeParse({ mode: 'custom', start, end: '2025-03-08T04:00:00.000Z' }).success).toBe(false);
    expect(AgentPerformanceRange.safeParse({ mode: 'custom', start, end: 'invalid' }).success).toBe(false);
    expect(AgentPerformanceRange.safeParse({ mode: 'custom', start: '0000-01-01T00:00:00Z', end: start }).success).toBe(false);
    expect(AgentPerformanceRange.safeParse({ mode: '30d', start }).success).toBe(false);
  });

  it('pools decisions, preserves measured zeroes, and gives workspace and single-agent reads the same row', async () => {
    const agents = [security, general];
    const runs = [
      run(general.id, { accepted: 1, costUsd: 0, durationMs: 0, provider: 'openai', model: 'old' }),
      run(security.id, { accepted: 3, dismissed: 6, costUsd: 0.2, durationMs: 1_500, provider: 'anthropic', model: 'new' }),
      run(general.id, { costUsd: 0.1 }),
      run(security.id, {}),
      run(null, {}),
    ];
    const read: PerformanceReader = async ({ agentId }) => ({
      agents: agentId ? agents.filter((agent) => agent.id === agentId) : agents,
      runs: agentId ? runs.filter((entry) => entry.agentId === agentId) : runs,
    });
    const all = AgentPerf.parse(await readAgentPerformance(read, scope, { mode: '30d' }, now));
    expect(all.summary).toMatchObject({ runs: 5, priced_runs: 3, decisions: 10, avg_accept_rate: 0.4, most_active_agent: general.id });
    expect(all.summary.total_cost_usd).toBeCloseTo(0.3);
    expect(all.agents[0]).toMatchObject({ avg_cost_usd: 0.05, avg_latency_ms: 0, accept_rate: 1, decisions: 1 });
    expect(all.agents.find((agent) => agent.key === 'unknown')).toMatchObject({
      accept_rate: null, decisions: 0, avg_cost_usd: null, avg_latency_ms: null,
    });
    for (const breakdown of [all.cost_by_agent, all.cost_by_model]) {
      expect(breakdown.reduce((sum, bucket) => sum + bucket.value, 0)).toBeCloseTo(all.summary.total_cost_usd!);
    }
    expect(all.cost_by_model.map((bucket) => [bucket.label, bucket.value])).toEqual([
      ['anthropic / new', 0.2], [null, 0.1], ['openai / old', 0],
    ]);
    const single = await readAgentPerformance(read, { ...scope, agentId: general.id }, { mode: '30d' }, now);
    expect(single.agents).toEqual([all.agents[0]]);
  });
});

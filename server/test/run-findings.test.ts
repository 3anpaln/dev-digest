import { expect, it, vi } from 'vitest';
import { getRunFindings, type RunFindingRead } from '../src/modules/reviews/run-findings.js';

const workspaceId = '10000000-0000-4000-8000-000000000001';
const runId = '20000000-0000-4000-8000-000000000001';
const finding = {
  id: '30000000-0000-4000-8000-000000000001',
  severity: 'CRITICAL' as const,
  title: 'Handle an empty result',
  file: 'src/feature.ts',
  start_line: 5,
  end_line: 5,
};

it('returns a position for each paged finding and binds it to its run, workspace, and severity', async () => {
  const read = vi.fn<() => Promise<RunFindingRead>>().mockResolvedValue({
    status: 'done',
    verdict: 'request_changes',
    counts: { critical: 2, warning: 0, suggestion: 0 },
    findings: [finding],
    hasMore: true,
  });
  const first = await getRunFindings(read, workspaceId, runId, { limit: 1, severity: 'CRITICAL' });
  expect(first).toMatchObject({
    status: 'done',
    next_cursor: expect.any(String),
    findings: [{ ...finding, cursor: expect.any(String) }],
  });
  if (first.status !== 'done') throw new Error('Expected completed review');
  const cursor = first.next_cursor;
  expect(cursor).toBe(first.findings[0]?.cursor);
  await getRunFindings(read, workspaceId, runId, { severity: 'CRITICAL', cursor });
  expect(read).toHaveBeenLastCalledWith(workspaceId, runId, {
    limit: 10,
    severity: 'CRITICAL',
    after: { id: finding.id, severity: 'CRITICAL' },
  });

  await expect(getRunFindings(read, workspaceId, runId, { severity: 'WARNING', cursor }))
    .rejects.toMatchObject({ code: 'validation_error' });
  await expect(getRunFindings(read, finding.id, runId, { severity: 'CRITICAL', cursor }))
    .rejects.toMatchObject({ code: 'validation_error' });
  await expect(getRunFindings(read, workspaceId, finding.id, { severity: 'CRITICAL', cursor }))
    .rejects.toMatchObject({ code: 'validation_error' });
  await expect(getRunFindings(read, workspaceId, runId, { severity: 'CRITICAL', cursor: `${cursor}!` }))
    .rejects.toMatchObject({ code: 'validation_error' });
  expect(read).toHaveBeenCalledTimes(2);
});

it('keeps single-finding details separate from pagination and preserves an absent legacy verdict', async () => {
  const detailed = { ...finding, rationale: 'The operation can return an empty result.', suggestion: null };
  const read = vi.fn<() => Promise<RunFindingRead>>().mockResolvedValue({
    status: 'done', verdict: null, counts: { critical: 1, warning: 0, suggestion: 0 },
    findings: [detailed], hasMore: false,
  });
  const actual = await getRunFindings(read, workspaceId, runId, { finding_id: finding.id });
  expect(read).toHaveBeenCalledWith(workspaceId, runId, { findingId: finding.id });
  expect(actual).toEqual({
    status: 'done',
    run_id: runId,
    verdict: null,
    counts: { critical: 1, warning: 0, suggestion: 0 },
    findings: [detailed],
  });
});

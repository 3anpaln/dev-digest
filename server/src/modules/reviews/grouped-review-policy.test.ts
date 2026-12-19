import { describe, expect, it } from 'vitest';
import type { FindingRecord, GroupedReviewChild } from '@devdigest/shared';
import { groupFindings, medianEstimate } from './grouped-review-policy.js';

const finding = (id: string, overrides: Partial<FindingRecord> = {}): FindingRecord => ({
  id, title: 'Missing validation for request payload', rationale: 'Validate request payload before writing to storage',
  severity: 'WARNING', category: 'bug', file: 'src/handler.ts', start_line: 10, end_line: 12,
  confidence: 0.9, review_id: 'review', accepted_at: null, dismissed_at: null, ...overrides,
});
const child = (id: string, findings: FindingRecord[], status: GroupedReviewChild['status'] = 'done'): GroupedReviewChild => ({
  run_id: id, agent_id: id, agent_name: id, status, findings, cost_usd: null, error: null,
});

describe('grouped review policy', () => {
  it('requires three usable observations and preserves zero in the median', () => {
    expect(medianEstimate([0, 1000, null])).toBeNull();
    expect(medianEstimate([0, 0, 1000, -1, null])).toBe(0);
    expect(medianEstimate([10, 1000, 40, 20])).toBe(30);
  });

  it('groups a paraphrase at an overlapping range and rejects unrelated or disjoint findings', () => {
    const first = finding('a');
    const paraphrase = finding('b', {
      title: 'Absent request payload check', rationale: 'Check request payload before writing to storage',
      start_line: 12, end_line: 14,
    });
    const unrelated = finding('c', { title: 'Race in cache eviction', rationale: 'Lock cache entries before eviction' });
    const elsewhere = finding('d', { file: 'src/other.ts' });
    const disjoint = finding('e', { start_line: 20, end_line: 21 });
    const result = groupFindings([child('one', [first]), child('two', [paraphrase, unrelated, elsewhere, disjoint])]);
    expect(result[0]).toEqual({
      members: [{ run_id: 'one', finding: first }, { run_id: 'two', finding: paraphrase }], conflict: false,
    });
    expect(result.slice(1).map(({ members, conflict }) => [members[0]?.finding.id, conflict]))
      .toEqual([['c', true], ['d', true], ['e', true]]);
  });

  it('requires every member to match and uses only successful omissions as conflict evidence', () => {
    const first = finding('a', { end_line: 10 });
    const bridge = finding('b', { end_line: 11 });
    const last = finding('c', { start_line: 11, end_line: 11 });
    expect(groupFindings([child('one', [first, last]), child('two', [bridge])])
      .map(({ members }) => members.map(({ finding }) => finding.id))).toEqual([['a', 'b'], ['c']]);
    const incomplete = [child('one', [first]), child('two', [], 'failed'), child('three', [], 'cancelled')];
    expect(groupFindings(incomplete)[0]?.conflict).toBe(false);
    expect(groupFindings([...incomplete, child('four', [])])[0]?.conflict).toBe(true);
    expect(groupFindings([child('one', [first]), child('two', [{ ...first, id: 'b', severity: 'CRITICAL' }])])[0]?.conflict).toBe(true);
  });
});

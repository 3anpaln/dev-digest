import { describe, expect, it } from 'vitest';
import type { Finding } from '@devdigest/shared';
import { aggregateEvalMetrics, hasConflictingExpectations, scoreEvalInput } from './scoring.js';

function finding(id: string, start: number, end = start, file = 'src/app.ts'): Finding {
  return { id, file, start_line: start, end_line: end, severity: 'WARNING',
    category: 'bug', title: id, rationale: 'Example finding', confidence: 1 };
}
function label(id: string, kind: 'must_find' | 'must_not_flag', startLine: number, endLine = startLine) {
  return { id, name: id, revision: 1, expectation: { kind, file: 'src/app.ts', startLine, endLine } };
}

describe('eval location scorer', () => {
  it('finds a maximum one-to-one inclusive match and counts unlabeled findings', () => {
    const result = scoreEvalInput([
      label('a', 'must_find', 2, 4),
      label('b', 'must_find', 2),
    ], [finding('first', 2), finding('second', 4), finding('other file', 2, 2, 'Src/app.ts')], 3, 1);
    expect(result.outcomes.map((outcome) => outcome.actual[0]?.id)).toEqual(['second', 'first']);
    expect(result.metrics).toMatchObject({ recall: 1, precision: 1, grounding: .75, unjudged: 1 });
  });

  it('breaks equal-cardinality matches by case ID and returned finding order', () => {
    const result = scoreEvalInput([
      label('c', 'must_find', 3, 4), label('b', 'must_find', 2, 3), label('a', 'must_find', 2, 3),
    ], [finding('returned first', 3), finding('returned second', 2)], 2, 0);
    expect(result.outcomes.map(({ actual }) => actual[0]?.id)).toEqual(['returned first', 'returned second', undefined]);
    expect(result.metrics).toMatchObject({ matched: 2, missed: 1 });
  });

  it('counts a forbidden finding once, even if it hits more than one negative case', () => {
    const result = scoreEvalInput([
      label('positive', 'must_find', 1), label('first negative', 'must_not_flag', 4, 5),
      label('second negative', 'must_not_flag', 5),
    ], [finding('wide', 1, 5)], 1, 0);
    expect(result.metrics).toMatchObject({ recall: 0, precision: 0, forbidden: 1, missed: 1, casesPassed: 0 });
  });

  it('treats clean expectations and undefined rates independently of grounding', () => {
    const clean = { id: 'clean', revision: 2, name: 'clean', expectation: { kind: 'clean' } as const };
    const empty = scoreEvalInput([clean], [], 0, 0);
    expect(empty.metrics).toMatchObject({ recall: null, precision: null, grounding: null, casesPassed: 1 });
    expect(scoreEvalInput([clean], [finding('noise', 3)], 1, 0).metrics.precision).toBe(0);
    expect(hasConflictingExpectations([clean, label('positive', 'must_find', 1)])).toBe(true);
    expect(hasConflictingExpectations([label('positive', 'must_find', 3, 4), label('negative', 'must_not_flag', 4)])).toBe(true);
    expect(aggregateEvalMetrics([empty.metrics, scoreEvalInput([clean], [], 0, 1).metrics]))
      .toMatchObject({ casesPassed: 2, grounding: 0 });
  });
});

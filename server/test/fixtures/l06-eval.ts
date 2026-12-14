import type { EvalCounters, EvalExpectation, EvalFixture, Finding } from '@devdigest/shared';
import { L06_SENSITIVITY_FIXTURE } from '../../src/modules/evals/l06-fixture.js';

const limitsFile = 'src/limits.ts';
const labelsFile = 'src/labels.ts';
const labelsDiff = [
  'diff --git a/src/labels.ts b/src/labels.ts',
  '--- a/src/labels.ts',
  '+++ b/src/labels.ts',
  '@@ -1 +1,3 @@',
  " export const spring = 'spring';",
  "+export const summer = 'summer';",
  "+export const autumn = 'autumn';",
].join('\n');

function location(kind: 'must_find' | 'must_not_flag', startLine: number, endLine = startLine): EvalExpectation {
  return { kind, file: limitsFile, startLine, endLine };
}

function finding(id: string, start: number, end = start, file = limitsFile): Finding {
  return {
    id, file, severity: 'WARNING', category: 'bug', title: id, rationale: id,
    start_line: start, end_line: end, confidence: 1,
  };
}

interface LocationExample {
  name: string;
  expectation: EvalExpectation;
  findings: Finding[];
  expected: Partial<EvalCounters>;
  rawDiff?: string;
}

const locationExamples: LocationExample[] = [
  { name: 'Exact match', expectation: location('must_find', 3),
    findings: [finding('Minimum equality fails', 3)], expected: { matched: 1, casesPassed: 1 } },
  { name: 'Partial overlap', expectation: location('must_find', 2, 4),
    findings: [finding('Incorrect minimum predicate', 3, 5)], expected: { matched: 1, casesPassed: 1 } },
  { name: 'Inclusive endpoint', expectation: location('must_find', 2, 3),
    findings: [finding('Minimum comparison at range endpoint', 3, 4)], expected: { matched: 1, casesPassed: 1 } },
  { name: 'Wrong file', expectation: location('must_find', 3),
    rawDiff: `${L06_SENSITIVITY_FIXTURE.rawDiff}\n${labelsDiff}`,
    findings: [finding('Cites another changed file', 3, 3, labelsFile)], expected: { missed: 1, unjudged: 1 } },
  { name: 'Disjoint range', expectation: location('must_find', 2, 3),
    findings: [finding('Cites the other predicate', 5, 6)], expected: { missed: 1, unjudged: 1 } },
  { name: 'Forbidden hit', expectation: location('must_not_flag', 8),
    findings: [finding('Flags the required sample size', 8)], expected: { forbidden: 1 } },
  { name: 'Forbidden pass', expectation: location('must_not_flag', 8),
    findings: [finding('Capacity incorrectly available at maximum', 6)], expected: { unjudged: 1, casesPassed: 1 } },
  { name: 'Clean input', expectation: { kind: 'clean' }, rawDiff: labelsDiff,
    findings: [], expected: { casesPassed: 1 } },
];

export const L06_SCORING_CASES = locationExamples.map(({ name, expectation, findings, expected, rawDiff }, index) => ({
  name, findings,
  fixture: {
    rawDiff: rawDiff ?? L06_SENSITIVITY_FIXTURE.rawDiff,
    metadata: { title: name }, context: {}, omissions: [],
  } satisfies EvalFixture,
  label: { id: `00000000-0000-4000-8000-${String(index + 200).padStart(12, '0')}`, name, revision: 1, expectation },
  expected: { matched: 0, missed: 0, forbidden: 0, unjudged: 0, casesPassed: 0, ...expected },
}));

const minimum = finding('Minimum incorrectly excludes equality', 3);
const capacity = finding('Capacity incorrectly includes equality', 6);
const forbidden = finding('Flags the required sample size', 8);
const invalid = finding('Cites a line outside the synthetic diff', 99);

export const L06_SCRIPTED_FINDINGS = {
  baseline: [minimum, forbidden, invalid],
  modified: [minimum, capacity],
  poor: [forbidden, invalid],
};

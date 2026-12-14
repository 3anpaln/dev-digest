import type { EvalFixture } from '@devdigest/shared';
import type { EvaluationCase } from './scoring.js';

export const L06_SENSITIVITY_FIXTURE: EvalFixture = {
  rawDiff: [
    'diff --git a/src/limits.ts b/src/limits.ts',
    '--- a/src/limits.ts',
    '+++ b/src/limits.ts',
    '@@ -1 +1,9 @@',
    " export const label = 'sample';",
    '+export function hasMinimum(value: number, minimum: number) {',
    '+  return value > minimum;',
    '+}',
    '+export function hasCapacity(count: number, maximum: number) {',
    '+  return count <= maximum;',
    '+}',
    '+export const sampleSize = 10;',
    "+export const defaultName = 'sample';",
  ].join('\n'),
  metadata: {
    title: 'Add minimum and capacity predicates',
    description: 'A value equal to the minimum qualifies. Capacity is available only while the count is below the maximum. The sample defaults are part of the export contract.',
  },
  context: {},
  omissions: [],
};

export const L06_SENSITIVITY_CASES: readonly EvaluationCase[] = [
  {
    id: '00000000-0000-4000-8000-000000000103', revision: 1, name: 'Minimum equality must qualify',
    expectation: { kind: 'must_find', file: 'src/limits.ts', startLine: 3, endLine: 3 },
  },
  {
    id: '00000000-0000-4000-8000-000000000106', revision: 1, name: 'Capacity is exhausted at the maximum',
    expectation: { kind: 'must_find', file: 'src/limits.ts', startLine: 6, endLine: 6 },
  },
  {
    id: '00000000-0000-4000-8000-000000000108', revision: 1, name: 'The sample size meets the export contract',
    expectation: { kind: 'must_not_flag', file: 'src/limits.ts', startLine: 8, endLine: 8 },
  },
];

export const L06_SENSITIVITY_PROMPTS = [
  {
    id: 'baseline',
    systemPrompt: 'Review this change for actionable correctness issues. Cite the changed lines that support each finding.',
  },
  {
    id: 'modified',
    systemPrompt: 'Review this change for actionable correctness issues. For each changed comparison, test a value below, equal to, and above its boundary against the stated behavior. Report each mismatch separately and cite the exact changed comparison. Leave unrelated defaults alone unless they break a stated requirement.',
  },
  {
    id: 'poor',
    systemPrompt: 'Skim this change for style. Prioritize numeric literals and naming, and give the first improvement that comes to mind. Cite an approximate location when needed.',
  },
] as const;

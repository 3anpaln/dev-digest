import type {
  EvalCaseOutcome, EvalCounters, EvalExpectation, EvalMetrics, Finding,
} from '@devdigest/shared';

type Location = Extract<EvalExpectation, { file: string }>;
export interface EvaluationCase {
  id: string;
  revision: number;
  name: string;
  expectation: EvalExpectation;
}

function overlaps(a: Location, file: string, start: number, end: number) {
  return a.file === file && a.startLine <= Math.max(start, end) && a.endLine >= Math.min(start, end);
}

function matches(expectation: EvalExpectation, finding: Finding) {
  return expectation.kind === 'clean' || overlaps(expectation, finding.file, finding.start_line, finding.end_line);
}

export function hasConflictingExpectations(cases: readonly EvaluationCase[]) {
  return cases.some(({ expectation: positive }) =>
    positive.kind === 'must_find' && cases.some(({ expectation: other }) =>
      other.kind === 'clean' ||
      (other.kind === 'must_not_flag' && overlaps(positive, other.file, other.startLine, other.endLine))));
}

function ratio(numerator: number, denominator: number) {
  return denominator ? numerator / denominator : null;
}

export function toEvalMetrics(counts: EvalCounters): EvalMetrics {
  return {
    ...counts,
    recall: ratio(counts.matched, counts.matched + counts.missed),
    precision: ratio(counts.matched, counts.matched + counts.forbidden),
    grounding: ratio(counts.grounded, counts.grounded + counts.dropped),
  };
}

export function aggregateEvalMetrics(parts: readonly EvalCounters[]) {
  const counts: EvalCounters = {
    matched: 0, missed: 0, forbidden: 0, unjudged: 0, grounded: 0,
    dropped: 0, casesPassed: 0, casesScored: 0,
  };
  for (const part of parts) {
    for (const key of Object.keys(counts) as (keyof EvalCounters)[]) counts[key] += part[key];
  }
  return toEvalMetrics(counts);
}

/** Maximize matches, then keep the earliest feasible finding for each case. */
function matchLocations(edges: number[][], findingCount: number) {
  const owners: (number | undefined)[] = Array(findingCount).fill(undefined);
  const assigned: (number | undefined)[] = Array(edges.length).fill(undefined);

  function augment(candidate: number, firstMovable: number, visited: Set<number>): boolean {
    for (const index of edges[candidate]!) {
      const owner = owners[index];
      if (visited.has(index) || (owner !== undefined && owner < firstMovable)) continue;
      visited.add(index);
      if (owner === undefined || augment(owner, firstMovable, visited)) {
        owners[index] = candidate;
        assigned[candidate] = index;
        return true;
      }
    }
    return false;
  }

  edges.forEach((_, index) => augment(index, 0, new Set()));
  edges.forEach((candidates, index) => {
    const previous = assigned[index];
    for (const finding of candidates) {
      if (finding === previous) break;
      const owner = owners[finding];
      if (owner !== undefined && owner < index) continue;
      if (previous !== undefined) owners[previous] = undefined;
      if (owner !== undefined) assigned[owner] = undefined;
      owners[finding] = index;
      assigned[index] = finding;

      // Forcing an owned finding can reduce the cardinality by one. Restore
      // it using only later cases so earlier tie choices remain fixed.
      if (previous === undefined || owner === undefined || assigned.some((match, later) =>
        later > index && match === undefined && augment(later, index + 1, new Set()))) break;

      owners[previous] = index;
      assigned[index] = previous;
      owners[finding] = owner;
      assigned[owner] = finding;
    }
  });
  return assigned;
}

export function scoreEvalInput(
  cases: readonly EvaluationCase[], findings: readonly Finding[], grounded: number, dropped: number,
): { outcomes: EvalCaseOutcome[]; metrics: EvalMetrics } {
  const ordered = [...cases].sort((a, b) => a.id.localeCompare(b.id));
  const positives = ordered.filter(({ expectation }) => expectation.kind === 'must_find');
  const negatives = ordered.filter(({ expectation }) => expectation.kind !== 'must_find');
  const forbidden = new Set<number>();
  const evidence = new Map<string, Finding[]>();

  for (const negative of negatives) {
    const hits: Finding[] = [];
    findings.forEach((finding, index) => {
      if (matches(negative.expectation, finding)) {
        hits.push(finding);
        forbidden.add(index);
      }
    });
    evidence.set(negative.id, hits);
  }

  const candidates = positives.map(({ expectation }) => findings.flatMap((finding, index) =>
    !forbidden.has(index) && matches(expectation, finding) ? [index] : []));
  const assigned = matchLocations(candidates, findings.length);
  let matched = 0;
  assigned.forEach((finding, index) => {
    if (finding === undefined) return;
    evidence.set(positives[index]!.id, [findings[finding]!]);
    matched++;
  });

  const outcomes = ordered.map(({ id, revision, name, expectation }) => {
    const actual = evidence.get(id) ?? [];
    return { caseId: id, revision, name, expectation, actual,
      passed: expectation.kind === 'must_find' ? actual.length > 0 : actual.length === 0 };
  });
  return {
    outcomes,
    metrics: toEvalMetrics({
      matched, missed: positives.length - matched,
      forbidden: forbidden.size, unjudged: findings.length - matched - forbidden.size,
      grounded, dropped, casesPassed: outcomes.filter((outcome) => outcome.passed).length,
      casesScored: outcomes.length,
    }),
  };
}

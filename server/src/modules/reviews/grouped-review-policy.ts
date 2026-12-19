import type { GroupedReview, GroupedReviewChild } from '@devdigest/shared';

export const HISTORY_LIMIT = 20;
export const HISTORY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export function medianEstimate(samples: (number | null)[]): number | null {
  const usable = samples.filter((value): value is number =>
    value !== null && Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
  if (usable.length < 3) return null;
  const middle = Math.floor(usable.length / 2);
  return usable.length % 2 ? usable[middle]! : (usable[middle - 1]! + usable[middle]!) / 2;
}

type Member = GroupedReview['groups'][number]['members'][number];
const stopWords = new Set(['the', 'and', 'for', 'with', 'from', 'this', 'that', 'when', 'can', 'could', 'should', 'will', 'into']);
const equivalents: Record<string, string> = {
  missing: 'absent', lack: 'absent', lacks: 'absent',
  check: 'validate', checks: 'validate', validation: 'validate', validate: 'validate',
  error: 'failure', errors: 'failure', failures: 'failure',
  concurrent: 'parallel', concurrency: 'parallel',
  duplicate: 'repeat', duplicated: 'repeat',
};

function terms(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])
    .filter((word) => word.length >= 3 && !stopWords.has(word))
    .map((word) => Object.hasOwn(equivalents, word) ? equivalents[word]! : word));
}

function similarity(left: Set<string>, right: Set<string>) {
  const shared = [...left].filter((word) => right.has(word)).length;
  return left.size && right.size ? shared / Math.sqrt(left.size * right.size) : 0;
}

export function groupFindings(children: GroupedReviewChild[]): GroupedReview['groups'] {
  const groups: Member[][] = [];
  const members = children.flatMap((child) =>
    child.findings.map((finding) => ({ run_id: child.run_id, finding })))
    .sort((a, b) => a.finding.id.localeCompare(b.finding.id));
  const tokens = new Map(members.map(({ finding }) => [finding.id, {
    title: terms(finding.title), description: terms(finding.rationale),
  }]));

  for (const member of members) {
    const { finding } = member;
    const words = tokens.get(finding.id)!;
    const group = groups.find((existing) => existing.every(({ finding: other }) => {
      if (other.file !== finding.file || other.end_line < finding.start_line ||
          finding.end_line < other.start_line) return false;
      const otherWords = tokens.get(other.id)!;
      return 0.6 * similarity(words.title, otherWords.title) +
        0.4 * similarity(words.description, otherWords.description) >= 0.65;
    }));
    if (group) group.push(member);
    else groups.push([member]);
  }

  return groups.map((group) => ({
    members: group,
    conflict: new Set(group.map(({ finding }) => finding.severity)).size > 1 ||
      children.some((child) => child.status === 'done' && !group.some(({ run_id }) => run_id === child.run_id)),
  }));
}

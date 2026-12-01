import type { PrDetail, SmartDiffFile, SmartDiffGroup, SmartDiffResponse, SmartDiffRole } from '@devdigest/shared';

const roleLabels: Record<SmartDiffRole, string> = {
  core: 'Core',
  tests: 'Tests',
  wiring: 'Wiring',
  docs: 'Docs',
  boilerplate: 'Boilerplate',
};

// Match the PR list's large-size cutoff.
const LARGE_DIFF_LINES = 400;

export function classifyFile(path: string): SmartDiffRole {
  const name = path.slice(path.lastIndexOf('/') + 1);

  if (
    /(?:\.lock|\.snap|\.min\.js)$|\.generated\./.test(name)
    || name === 'pnpm-lock.yaml' || name === 'package-lock.json'
    || /^(?:dist|build)\//.test(path) || /(?:^|\/)__snapshots__\//.test(path)
  ) return 'boilerplate';

  if (
    /\.(?:test\.tsx?|spec\.ts)$/.test(name)
    || /(?:^|\/)(?:test|tests|__tests__)\//.test(path) || path.startsWith('e2e/')
  ) return 'tests';

  if (
    /^(?:index\.(?:ts|js)|tsconfig.*\.json|docker-compose.*\.yml)$/.test(name)
    || /\.config\.|^\.(?:eslintrc|env)/.test(name)
    || /^(?:\.github|\.claude)\//.test(path)
  ) return 'wiring';

  if (/\.md$|^(?:README|CHANGELOG|LICENSE$)/.test(name) || path.startsWith('docs/')) return 'docs';

  return 'core';
}

export function buildSmartDiff(
  detail: Pick<PrDetail, 'files' | 'additions' | 'deletions'>,
  findings: readonly { file: string; startLine: number }[],
): SmartDiffResponse {
  const linesByFile = new Map<string, Set<number>>();
  for (const { file, startLine } of findings) {
    if (!Number.isInteger(startLine) || startLine <= 0) continue;
    const lines = linesByFile.get(file) ?? new Set<number>();
    lines.add(startLine);
    linesByFile.set(file, lines);
  }

  const filesByRole: Record<SmartDiffRole, SmartDiffFile[]> = {
    core: [],
    tests: [],
    wiring: [],
    docs: [],
    boilerplate: [],
  };
  for (const { path, additions, deletions } of detail.files) {
    filesByRole[classifyFile(path)].push({
      path,
      additions,
      deletions,
      finding_lines: [...(linesByFile.get(path) ?? [])].sort((a, b) => a - b),
    });
  }

  const groups: SmartDiffGroup[] = [];
  for (const role of Object.keys(filesByRole) as SmartDiffRole[]) {
    const files = filesByRole[role];
    if (files.length) groups.push({ role, files });
  }

  const totalLines = detail.additions + detail.deletions;
  const tooBig = totalLines >= LARGE_DIFF_LINES;
  return {
    groups,
    split_suggestion: {
      too_big: tooBig,
      total_lines: totalLines,
      proposed_splits: tooBig && groups.length > 1
        ? groups.map(({ role, files }) => ({ name: roleLabels[role], files: files.map(({ path }) => path) }))
        : [],
    },
  };
}

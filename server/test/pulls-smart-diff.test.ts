import { describe, expect, it } from 'vitest';
import { SmartDiffResponse, type PrFile } from '@devdigest/shared';
import { buildSmartDiff, classifyFile } from '../src/modules/pulls/smart-diff.js';

describe('Smart Diff file roles', () => {
  it.each([
    ['src/__tests__/__snapshots__/x.snap', 'boilerplate'],
    ['.claude/skills/security/SKILL.md', 'wiring'],
    ['e2e/README.md', 'tests'],
    ['client/pnpm-lock.yaml', 'boilerplate'],
    ['client/package-lock.json', 'boilerplate'],
    ['yarn.lock', 'boilerplate'],
    ['Cargo.lock', 'boilerplate'],
    ['src/__snapshots__/component.png', 'boilerplate'],
    ['src/legacy.snap', 'boilerplate'],
    ['build/README.md', 'boilerplate'],
    ['dist/bundle.ts', 'boilerplate'],
    ['src/payment.generated.ts', 'boilerplate'],
    ['assets/chart.min.js', 'boilerplate'],
    ['src/widgets/chart.test.tsx', 'tests'],
    ['server/src/payments.it.test.ts', 'tests'],
    ['src/widgets/chart.spec.ts', 'tests'],
    ['server/test/index.ts', 'tests'],
    ['packages/widgets/tests/fixtures.yaml', 'tests'],
    ['src/__tests__/helpers.ts', 'tests'],
    ['src/api/index.ts', 'wiring'],
    ['src/api/index.js', 'wiring'],
    ['src/ui/vite.config.ts', 'wiring'],
    ['client/tsconfig.app.json', 'wiring'],
    ['client/.eslintrc.json', 'wiring'],
    ['server/.env.example', 'wiring'],
    ['docker-compose.test.yml', 'wiring'],
    ['.github/README.md', 'wiring'],
    ['docs/specification.txt', 'docs'],
    ['src/notes.md', 'docs'],
    ['packages/README.rst', 'docs'],
    ['CHANGELOG', 'docs'],
    ['LICENSE', 'docs'],
    ['src/payments/charge.ts', 'core'],
    ['src/build/charge.ts', 'core'],
  ] as const)('%s is %s', (path, expectedRole) => {
    expect(classifyFile(path)).toBe(expectedRole);
  });
});

describe('Smart Diff response', () => {
  const files: PrFile[] = [
    { path: 'package-lock.json', additions: 220, deletions: 99, patch: null },
    { path: 'src/charge.ts', additions: 55, deletions: 9 },
    { path: 'README.md', additions: 1, deletions: 0 },
    { path: 'src/charge.test.ts', additions: 12, deletions: 0 },
    { path: 'src/index.ts', additions: 0, deletions: 1 },
    { path: 'src/refund.ts', additions: 0, deletions: 3 },
  ];

  it('orders groups and projects unique positive start lines for changed files', () => {
    const result = buildSmartDiff({ files, additions: 288, deletions: 112 }, [
      { file: 'src/charge.ts', startLine: 16 },
      { file: 'src/charge.ts', startLine: 8 },
      { file: 'src/charge.ts', startLine: 8 },
      { file: 'src/charge.ts', startLine: 0 },
      { file: 'src/refund.ts', startLine: -1 },
      { file: 'package-lock.json', startLine: 300 },
      { file: 'package/removed.ts', startLine: 10 },
    ]);

    expect(SmartDiffResponse.parse(result)).toEqual(result);
    expect(result.groups.map(({ role }) => role)).toEqual(['core', 'tests', 'wiring', 'docs', 'boilerplate']);
    expect(result.groups[0]?.files).toEqual([
      { path: 'src/charge.ts', additions: 55, deletions: 9, finding_lines: [8, 16] },
      { path: 'src/refund.ts', additions: 0, deletions: 3, finding_lines: [] },
    ]);
    expect(result.groups[4]?.files[0]?.finding_lines).toEqual([300]);
    expect(result.split_suggestion).toEqual({
      too_big: true,
      total_lines: 400,
      proposed_splits: [
        { name: 'Core', files: ['src/charge.ts', 'src/refund.ts'] },
        { name: 'Tests', files: ['src/charge.test.ts'] },
        { name: 'Wiring', files: ['src/index.ts'] },
        { name: 'Docs', files: ['README.md'] },
        { name: 'Boilerplate', files: ['package-lock.json'] },
      ],
    });
  });

  it('omits unpopulated groups and only proposes splits for large diffs with several roles', () => {
    expect(buildSmartDiff({ files, additions: 287, deletions: 112 }, []).split_suggestion).toEqual({
      total_lines: 399,
      too_big: false,
      proposed_splits: [],
    });
    expect(buildSmartDiff({ files: files.slice(0, 1), additions: 300, deletions: 100 }, [])).toEqual({
      groups: [{
        role: 'boilerplate',
        files: [{ path: 'package-lock.json', additions: 220, deletions: 99, finding_lines: [] }],
      }],
      split_suggestion: { too_big: true, total_lines: 400, proposed_splits: [] },
    });
  });
});

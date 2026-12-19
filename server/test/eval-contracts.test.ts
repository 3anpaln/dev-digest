import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { EvalExpectation, EvalManualCasePreview } from '@devdigest/shared';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const server = '../src/vendor/shared/contracts/';
const client = '../../client/src/vendor/shared/contracts/';
function section(path: string, start: string, end: string) {
  const source = read(path);
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error('Missing eval contract section in ' + path);
  return source.slice(a, b);
}

it('keeps eval schemas and their existing eval base definitions identical across packages', () => {
  expect(read(server + 'eval-pipeline.ts')).toBe(read(client + 'eval-pipeline.ts'));
  expect(read(server + 'l06.ts')).toBe(read(client + 'l06.ts'));
  expect(section(server + 'knowledge.ts', '// ---- Eval ----', '// ---- Memory ----'))
    .toBe(section(client + 'knowledge.ts', '// ---- Eval ----', '// ---- Memory ----'));
  expect(section(server + 'eval-ci.ts', 'export const EvalCaseInput', 'export const ComposeReviewInput'))
    .toBe(section(client + 'eval-ci.ts', 'export const EvalCaseInput', 'export const ComposeReviewInput'));
  const inherited = {
    'knowledge.ts': ['Provider', 'ReviewStrategy'],
    'findings.ts': ['Finding', 'Severity', 'FindingCategory', 'FindingKind', 'TrifectaComponent', 'TrifectaEvidence'],
  };
  for (const [file, symbols] of Object.entries(inherited)) {
    for (const symbol of symbols) {
      const declaration = (root: string) =>
        section(root + file, 'export const ' + symbol + ' =', 'export type ' + symbol + ' =');
      expect(declaration(server), symbol).toBe(declaration(client));
    }
  }
});

it('normalizes an omitted end line and rejects a backward range', () => {
  const point = { kind: 'must_find', file: 'src/example.ts', startLine: 5 };
  expect(EvalExpectation.parse(point)).toEqual({ ...point, endLine: 5 });
  expect(EvalExpectation.safeParse({ ...point, endLine: 4 }).success).toBe(false);
});

it('accepts a clean-only preview and requires selectable lines for each listed path', () => {
  expect(EvalManualCasePreview.parse({ files: [] })).toEqual({ files: [] });
  expect(EvalManualCasePreview.safeParse({ files: [{ path: 'src/removed.ts', rawRange: [0, 5], spans: [] }] }).success).toBe(false);
});

import { createHash } from 'node:crypto';
import type { EvalExpectation, EvalFixture } from '@devdigest/shared';
import type { Db } from './client.js';
import { evalCases } from './schema.js';

const examples = [
  {
    slug: 'limits', title: 'Raise import limits',
    description: 'The minimum is inclusive. The documented default batch size is now 20.',
    before: ['export const qualifies = (value: number) => value >= 10;', 'export const batchSize = 10;'],
    after: ['export const qualifies = (value: number) => value > 10;', 'export const batchSize = 20;'],
    mustFind: 'Minimum equality must qualify', mustNotFlag: 'The documented batch size is valid',
  },
  {
    slug: 'invoice', title: 'Update invoice helpers',
    description: 'The net total subtracts credits from the subtotal. Invoices now display three decimal places.',
    before: ['export const net = (subtotal: number, credit: number) => subtotal - credit;', 'export const decimalPlaces = 2;'],
    after: ['export const net = (subtotal: number, credit: number) => subtotal + credit;', 'export const decimalPlaces = 3;'],
    mustFind: 'Invoice credits reduce the total', mustNotFlag: 'Three decimal places are required',
  },
  {
    slug: 'labels', title: 'Refresh dashboard labels',
    description: 'Only archived records should be hidden. The new button label is Save changes.',
    before: ['export const isVisible = (archived: boolean) => !archived;', 'export const saveLabel = "Save";'],
    after: ['export const isVisible = (archived: boolean) => archived;', 'export const saveLabel = "Save changes";'],
    mustFind: 'Visibility excludes archived records', mustNotFlag: 'The new button copy is valid',
  },
  {
    slug: 'time', title: 'Update duration display',
    description: 'One second is 1,000 milliseconds. The user-facing abbreviation should be ms.',
    before: ['export const toMs = (seconds: number) => seconds * 1000;', 'export const elapsedUnit = "milliseconds";'],
    after: ['export const toMs = (seconds: number) => seconds * 100;', 'export const elapsedUnit = "ms";'],
    mustFind: 'Seconds convert to milliseconds at 1,000 per second', mustNotFlag: 'The requested unit abbreviation is valid',
  },
] as const;

function seedCaseId(agentId: string, slug: string, kind: string): string {
  const hash = createHash('sha256').update(`devdigest:demo-eval:${agentId}:${slug}:${kind}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export async function seedReviewerEvalCases(db: Pick<Db, 'insert'>, workspaceId: string, agentId: string) {
  const rows = examples.flatMap(({ slug, title, description, before, after, mustFind, mustNotFlag }) => {
    const file = `src/${slug}.ts`;
    const fixture: EvalFixture = {
      rawDiff: [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, '@@ -1,2 +1,2 @@',
        ...before.map((line) => '-' + line), ...after.map((line) => '+' + line)].join('\n'),
      metadata: { title, description }, context: {}, omissions: ['Source review enrichment'],
    };
    const positive: EvalExpectation = { kind: 'must_find', file, startLine: 1, endLine: 1 };
    const negative: EvalExpectation = { kind: 'must_not_flag', file, startLine: 2, endLine: 2 };
    const labels = [[mustFind, positive], [mustNotFlag, negative]] as const;
    return labels.map(([name, expectation]) => ({
      id: seedCaseId(agentId, slug, expectation.kind), workspaceId, ownerKind: 'agent' as const, ownerId: agentId,
      name, fixture, inputDiff: fixture.rawDiff, expectedOutput: expectation, state: 'active' as const,
    }));
  });
  await db.insert(evalCases).values(rows).onConflictDoNothing({ target: evalCases.id });
}

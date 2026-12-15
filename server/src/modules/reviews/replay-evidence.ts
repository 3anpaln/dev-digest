import { EvalFixture } from '@devdigest/shared';
import type { Db } from '../../db/client.js';
import { evalReviewEvidence } from '../../db/schema.js';
import { parseUnifiedDiff } from '../../adapters/git/diff-parser.js';

export async function saveReviewReplayEvidence(
  db: Pick<Db, 'insert'>, runId: string, fixture: EvalFixture, skillIds: string[],
) {
  const parsed = EvalFixture.safeParse(fixture);
  if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > 512 * 1024) return false;
  if (!parsed.data.metadata.revisionSource || !parseUnifiedDiff(parsed.data.rawDiff, true).files.some(({ hunks }) => hunks.length)) {
    return false;
  }
  await db.insert(evalReviewEvidence).values({ runId, fixture: parsed.data, skillIds })
    .onConflictDoNothing();
  return true;
}

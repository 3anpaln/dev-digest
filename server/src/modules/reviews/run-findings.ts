import { Verdict, type Severity } from '@devdigest/shared';
import { AppError, NotFoundError, ValidationError } from '../../platform/errors.js';
import type { ReviewUsage } from './model-usage.js';

export interface FindingPosition {
  id: string;
  severity: Severity;
}

export type RunFindingSelection =
  | { findingId: string }
  | { limit: number; severity?: Severity; after?: FindingPosition };

export interface RunFindingQuery {
  limit?: number | undefined;
  severity?: Severity | undefined;
  cursor?: string | undefined;
  finding_id?: string | undefined;
}

export type RunFinding = FindingPosition & {
  title: string;
  file: string;
  start_line: number;
  end_line: number;
  rationale?: string;
  suggestion?: string | null;
};

export type RunFindingRead =
  | { status: 'not_found' | 'results_unavailable' | 'finding_not_found' }
  | { status: 'running' | 'failed' | 'cancelled' }
  | {
    status: 'done';
    verdict: string | null;
    usage?: ReviewUsage;
    counts: { critical: number; warning: number; suggestion: number };
    findings: RunFinding[];
    hasMore: boolean;
  };

type ReadRunFindings = (workspaceId: string, runId: string, selection: RunFindingSelection) => Promise<RunFindingRead>;

const uuidShape = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function getRunFindings(
  read: ReadRunFindings,
  workspaceId: string,
  runId: string,
  query: RunFindingQuery,
) {
  const scope = [workspaceId, runId.toLowerCase(), query.severity ?? 'all'].join(':');
  let after: FindingPosition | undefined;
  if (query.cursor) {
    const decoded = Buffer.from(query.cursor, 'base64url');
    const [workspace, run, filter, severity, id, extra] = decoded.toString('utf8').split(':');
    if (decoded.toString('base64url') !== query.cursor ||
        [workspace, run, filter].join(':') !== scope || extra !== undefined ||
        !id || !uuidShape.test(id) ||
        (severity !== 'CRITICAL' && severity !== 'WARNING' && severity !== 'SUGGESTION') ||
        (query.severity !== undefined && query.severity !== severity)) {
      throw new ValidationError('Cursor does not match this run or severity filter. Start without a cursor.');
    }
    after = { id, severity };
  }

  const result = await read(workspaceId, runId, query.finding_id
    ? { findingId: query.finding_id }
    : {
      limit: query.limit ?? 10,
      ...(query.severity !== undefined ? { severity: query.severity } : {}),
      ...(after ? { after } : {}),
    });

  if (result.status === 'not_found') throw new NotFoundError('Review run not found');
  if (result.status === 'finding_not_found') throw new NotFoundError('Finding not found in this review run');
  if (result.status === 'results_unavailable') {
    throw new AppError('results_unavailable', 'Saved results are unavailable for this review run', 404);
  }
  if (result.status !== 'done') return { run_id: runId, status: result.status };

  const findings: (RunFinding & { cursor?: string })[] = result.findings.map((finding) => query.finding_id ? finding : {
    ...finding,
    cursor: Buffer.from(`${scope}:${finding.severity}:${finding.id}`).toString('base64url'),
  });
  const nextCursor = result.hasMore ? findings.at(-1)?.cursor : undefined;
  const verdict = Verdict.safeParse(result.verdict);
  return {
    run_id: runId,
    status: result.status,
    verdict: verdict.success ? verdict.data : null,
    counts: result.counts,
    ...(result.usage && { usage: result.usage }),
    findings,
    ...(nextCursor ? { next_cursor: nextCursor } : {}),
  };
}

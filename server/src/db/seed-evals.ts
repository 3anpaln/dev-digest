import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { EvalExpectation, EvalFixture } from '@devdigest/shared';
import type { Db } from './client.js';
import { evalCases } from './schema.js';

const examples = [
  {
    seedKey: 'invoice',
    previousDiff: 'c3078e0cff2a11ad9712bebd98865e6a',
    title: 'Refactor report generation and metadata loading',
    description: 'A report is ready only after it has been persisted. Storage failures are returned as 503. The region and locale catalogs are independent.',
    required: {
      previousName: 'Invoice credits reduce the total',
      name: 'Wait for report persistence before responding',
      file: 'src/reports/finish-report.ts',
      prefix: ['export async function finishReport(reply: FastifyReply, report: Report) {', '  try {'],
      before: '    await reportStore.save(report);',
      after: '    reportStore.save(report);',
      suffix: ['    return reply.code(201).send({ id: report.id });', '  } catch {', '    return reply.code(503).send({ error: "Storage unavailable" });', '  }', '}'],
      notes: 'The handler now returns 201 before persistence completes. A rejected save promise also bypasses the catch block.',
    },
    forbidden: {
      previousName: 'Three decimal places are required',
      name: 'Parallel reads of independent catalogs are valid',
      file: 'src/reports/load-catalogs.ts',
      prefix: ['export async function loadCatalogs() {'],
      before: '  const regions = await listRegions(), locales = await listLocales();',
      after: '  const [regions, locales] = await Promise.all([listRegions(), listLocales()]);',
      suffix: ['  return { regions, locales };', '}'],
      notes: 'The reads do not depend on one another. The awaited Promise.all returns both results and propagates a rejection.',
    },
  },
  {
    seedKey: 'labels',
    previousDiff: '6a325102e0bd1cbc043a679e741f719c',
    title: 'Simplify the jobs HTTP handlers',
    description: 'The published GET /jobs response is an object with an items array and a nullable nextCursor. The error code for an unknown job is JOB_NOT_FOUND, and its diagnostic message may be revised.',
    required: {
      previousName: 'Visibility excludes archived records',
      name: 'Preserve the jobs list response envelope',
      file: 'src/jobs/list-route.ts',
      prefix: ['export async function listJobs(request: ListJobsRequest, reply: FastifyReply) {', '  const { items, nextCursor } = await jobs.list(request.query);'],
      before: '  return reply.send({ items, nextCursor });',
      after: '  return reply.send(items);',
      suffix: ['}'],
      notes: 'Returning the array breaks clients that read response.items and drops nextCursor, so clients cannot fetch the next page.',
    },
    forbidden: {
      previousName: 'The new button copy is valid',
      name: 'A clearer diagnostic preserves the not-found contract',
      file: 'src/jobs/get-route.ts',
      prefix: ['export async function getJob(request: GetJobRequest, reply: FastifyReply) {', '  const job = await jobs.find(request.params.id);', '  if (!job) {'],
      before: '    return reply.code(404).send({ code: "JOB_NOT_FOUND", message: "Unknown job" });',
      after: '    return reply.code(404).send({ code: "JOB_NOT_FOUND", message: "The requested job was not found" });',
      suffix: ['  }', '  return reply.send(job);', '}'],
      notes: 'The HTTP status, machine-readable code, and response fields stay the same. The message is diagnostic.',
    },
  },
  {
    seedKey: 'limits',
    previousDiff: '005964c26c3b47cc1deccfc4f0f3b746',
    title: 'Simplify job page limits',
    description: 'The query schema accepts integers from zero through 100. Omitted limit defaults to 25. Explicit limit=0 returns the total count and an empty items array.',
    required: {
      previousName: 'Minimum equality must qualify',
      name: 'Honor an explicit zero page size',
      file: 'src/jobs/page-options.ts',
      prefix: ['const DEFAULT_LIMIT = 25;', 'export function resolvePageSize(query: { limit?: number }) {'],
      before: '  const limit = query.limit ?? DEFAULT_LIMIT;',
      after: '  const limit = query.limit || DEFAULT_LIMIT;',
      suffix: ['  return limit;', '}'],
      notes: 'The new fallback treats a valid 0 as missing. A count-only request now reads and returns up to 25 jobs.',
    },
    forbidden: {
      previousName: 'The documented batch size is valid',
      name: 'A zero-size page keeps its total count',
      file: 'src/jobs/read-page.ts',
      prefix: ['export async function readPage(limit: number) {', '  const total = await jobs.count();'],
      before: '  const items = limit > 0 ? await jobs.list({ limit }) : [];',
      after: '  const items = limit === 0 ? [] : await jobs.list({ limit });',
      suffix: ['  return { items, total };', '}'],
      notes: 'The route validates nonnegative limits. Both forms skip the item query at zero and keep the total count.',
    },
  },
  {
    seedKey: 'time',
    previousDiff: '9362dd6c01f3082080ed731562f83133',
    title: 'Update how job status and timestamps are persisted',
    description: 'Marking a job complete applies to the selected job only. Touching a job refreshes its updatedAt timestamp.',
    required: {
      previousName: 'Seconds convert to milliseconds at 1,000 per second',
      name: 'Complete only the requested job',
      file: 'src/jobs/complete-job.ts',
      prefix: ['export async function completeJob(jobId: string) {', '  await db.update(jobs)', '    .set({ state: "completed" })'],
      before: '    .where(and(eq(jobs.id, jobId), eq(jobs.state, "running")));',
      after: '    .where(eq(jobs.state, "running"));',
      suffix: ['}'],
      notes: 'The update drops the job ID filter. If two jobs are running, completing either job marks both as completed.',
    },
    forbidden: {
      previousName: 'The requested unit abbreviation is valid',
      name: 'Refreshing a job timestamp retains its row filter',
      file: 'src/jobs/touch-job.ts',
      prefix: ['export async function touchJob(jobId: string, clock: Clock) {', '  await db.update(jobs)'],
      before: '    .set({ updatedAt: new Date() })',
      after: '    .set({ updatedAt: clock.now() })',
      suffix: ['    .where(eq(jobs.id, jobId));', '}'],
      notes: 'The clock supplies the current time and the update still targets the requested job. The injected clock also supports deterministic tests.',
    },
  },
] as const;

function seedCaseId(agentId: string, slug: string, kind: string): string {
  const hash = createHash('sha256').update(`devdigest:demo-eval:${agentId}:${slug}:${kind}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function fileDiff(change: (typeof examples)[number]['required' | 'forbidden']) {
  const { file, prefix, before, after, suffix } = change;
  const lines = prefix.length + 1 + suffix.length;
  return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -1,${lines} +1,${lines} @@`,
    ...prefix.map((line) => ' ' + line), '-' + before, '+' + after, ...suffix.map((line) => ' ' + line)].join('\n');
}

export async function seedReviewerEvalCases(db: Pick<Db, 'transaction'>, workspaceId: string, agentId: string) {
  await db.transaction(async (tx) => {
    for (const { seedKey, previousDiff, title, description, required, forbidden } of examples) {
      const fixture: EvalFixture = {
        rawDiff: [fileDiff(required), fileDiff(forbidden)].join('\n'),
        metadata: { title, description }, context: {}, omissions: ['Source review enrichment'],
      };
      for (const [change, kind, previousLine] of [[required, 'must_find', 1], [forbidden, 'must_not_flag', 2]] as const) {
        const line = change.prefix.length + 1;
        const expectedOutput: EvalExpectation = { kind, file: change.file, startLine: line, endLine: line };
        const content = { name: change.name, fixture, inputDiff: fixture.rawDiff, expectedOutput, notes: change.notes };
        const previousExpectation: EvalExpectation = {
          kind, file: `src/${seedKey}.ts`, startLine: previousLine, endLine: previousLine,
        };
        await tx.insert(evalCases)
          .values({ id: seedCaseId(agentId, seedKey, kind), workspaceId, ownerKind: 'agent', ownerId: agentId, state: 'active', ...content })
          .onConflictDoUpdate({
            target: evalCases.id,
            set: { ...content, revision: sql`${evalCases.revision} + 1` },
            // Upgrade the original seeded input in place. Changed labels or ranges signal a customized case.
            setWhere: and(
              eq(evalCases.workspaceId, workspaceId), eq(evalCases.ownerKind, 'agent'), eq(evalCases.ownerId, agentId),
              eq(evalCases.state, 'active'), isNull(evalCases.sourceFindingId),
              eq(evalCases.name, change.previousName), eq(evalCases.expectedOutput, previousExpectation),
              sql`md5(${evalCases.inputDiff}) = ${previousDiff}`,
            ),
          });
      }
    }
  });
}

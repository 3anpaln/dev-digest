import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { GroupedReview, GroupedReviewHistory, ReviewAgentEstimate, RunRequest, Severity, Verdict } from '@devdigest/shared';
import type { RunEvent } from '@devdigest/shared';
import { z } from 'zod';
import { getContext } from '../_shared/context.js';
import { IdParams } from '../_shared/schemas.js';
import { NotFoundError } from '../../platform/errors.js';
import { ReviewService } from './service.js';
import { ReviewUsage } from './model-usage.js';

const RunFindingsQuery = z.object({
  severity: Severity.optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  cursor: z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/).optional(),
  finding_id: z.string().uuid().optional(),
}).strict().refine(
  (query) => !query.finding_id || (query.severity === undefined && query.limit === undefined && query.cursor === undefined),
  { message: 'Request finding_id by itself without severity, limit, or cursor', path: ['finding_id'] },
);

const RunFindingsResponse = z.discriminatedUnion('status', [
  z.object({ run_id: z.string().uuid(), status: z.enum(['running', 'failed', 'cancelled']) }),
  z.object({
    run_id: z.string().uuid(),
    status: z.literal('done'),
    verdict: Verdict.nullable(),
    usage: ReviewUsage.optional(),
    counts: z.object({ critical: z.number(), warning: z.number(), suggestion: z.number() }),
    findings: z.array(z.object({
      id: z.string().uuid(),
      severity: Severity,
      title: z.string(),
      file: z.string(),
      start_line: z.number().int(),
      end_line: z.number().int(),
      cursor: z.string().optional(),
      rationale: z.string().optional(),
      suggestion: z.string().nullable().optional(),
    })).max(50),
    next_cursor: z.string().optional(),
  }),
]);

/**
 * reviews module.
 *   POST   /pulls/:id/review  {agentId} | {all:true} | {agentIds}  → run review(s); returns runs
 *   GET    /runs/:id/events                            → SSE stream of RunEvent (replay-first)
 *   GET    /runs/:id/trace                             → the single-document RunTrace
 *   GET    /runs/:id/findings                          → saved verdict + bounded findings for the run
 *   GET    /pulls/:id/reviews                          → persisted reviews + findings for a PR
 *   POST   /findings/:id/(accept|dismiss)              → finding actions
 */
const FINDING_ACTIONS = ['accept', 'dismiss'] as const;
export default async function reviewsRoutes(appBase: FastifyInstance) {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const { container } = app;
  const service = new ReviewService(container);

  // ---- Run a review (manual trigger) -------------------------------
  // Tight per-route limit: each call can fan out to expensive LLM runs.
  // Keep legacy body parsing and validate explicit grouped selectors at the boundary.
  app.post(
    '/pulls/:id/review',
    { schema: { params: IdParams }, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
    const { workspaceId } = await getContext(container, req);
    const body = RunRequest.parse(req.body ?? {});
    const targets = await service.resolveTargets(workspaceId, body);
    const result = await service.runReview(
      workspaceId,
      req.params.id,
      targets,
      req.log,
      body.agentIds !== undefined,
    );
    return { pr_id: req.params.id, ...result };
  });

  app.get('/pulls/:id/review-estimates', {
    schema: { params: IdParams, response: { 200: z.array(ReviewAgentEstimate) } },
  }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return service.agentEstimates(workspaceId, req.params.id);
  });

  app.get('/multi-agent-runs', {
    schema: {
      querystring: z.object({
        cursor: z.string().uuid().optional(),
        limit: z.coerce.number().int().min(1).max(50).default(25),
      }).strict(),
      response: { 200: GroupedReviewHistory },
    },
  }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return service.groupedReviewHistory(workspaceId, req.query.limit, req.query.cursor);
  });

  app.get('/multi-agent-runs/:id', {
    schema: { params: IdParams, response: { 200: GroupedReview } },
  }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return service.groupedReview(workspaceId, req.params.id);
  });

  // ---- SSE: live run events (replay buffer first, then live; ends on done) -
  // No rate limit: SSE is one long-lived connection, not burst traffic.
  app.get(
    '/runs/:id/events',
    { schema: { params: IdParams }, config: { rateLimit: false } },
    async (req, reply) => {
    const { workspaceId, userId } = await getContext(container, req);
    const runId = req.params.id;
    if (!await service.canReadRunEvents(workspaceId, userId, runId)) throw new NotFoundError('Run not found');

    reply.sse(
      (async function* () {
        // Bridge the in-memory RunBus to an async iterator the SSE plugin drains.
        const queue: RunEvent[] = [];
        let resolve: (() => void) | null = null;
        let done = false;

        const unsubscribe = container.runBus.subscribe(runId, (e) => {
          queue.push(e);
          resolve?.();
        });
        const offDone = container.runBus.onDone(runId, () => {
          done = true;
          resolve?.();
        });

        try {
          while (true) {
            if (queue.length === 0) {
              if (done) break;
              await new Promise<void>((r) => (resolve = r));
              resolve = null;
              continue;
            }
            const e = queue.shift()!;
            yield {
              id: String(e.seq),
              event: e.kind,
              data: JSON.stringify(e),
            };
          }
        } finally {
          unsubscribe();
          offDone();
        }
      })(),
    );
  });

  // ---- Active (in-flight) runs for a PR (server source of truth) ----------
  app.get('/pulls/:id/runs/active', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return service.activeRuns(workspaceId, req.params.id);
  });

  // ---- All runs for a PR (any status; the run history, incl. failures) -----
  app.get('/pulls/:id/runs', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId, userId } = await getContext(container, req);
    return service.listRuns(workspaceId, userId, req.params.id);
  });

  // ---- Delete one run from the history (+ its trace) ----------------------
  app.delete('/runs/:id', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    const ok = await service.deleteRun(workspaceId, req.params.id);
    return { ok };
  });

  // ---- Cancel an in-flight run --------------------------------------------
  app.post('/runs/:id/cancel', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    const runId = req.params.id;
    const cancelled = await service.cancelRun(workspaceId, runId);
    req.log.info({ workspaceId, runId, cancelled }, 'Review cancellation requested');
    return { ok: true, cancelled };
  });

  // ---- Run trace (single document; A5 enriches with multi-agent/stats) ----
  app.get('/runs/:id/trace', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId, userId } = await getContext(container, req);
    const trace = await service.getRunTrace(workspaceId, userId, req.params.id);
    if (!trace) throw new NotFoundError('Run trace not found');
    return trace;
  });

  // ---- Reads --------------------------------------------------------------
  app.get('/runs/:id/findings', {
    schema: { params: IdParams, querystring: RunFindingsQuery, response: { 200: RunFindingsResponse } },
  }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return service.getRunFindings(workspaceId, req.params.id, req.query);
  });

  app.get('/pulls/:id/reviews', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return service.reviewsForPull(workspaceId, req.params.id);
  });

  // ---- Delete a whole review run (one agent's pass) + its findings --------
  app.delete('/reviews/:id', { schema: { params: IdParams } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    const ok = await service.deleteReview(workspaceId, req.params.id);
    if (!ok) throw new NotFoundError('Review not found');
    return { ok: true };
  });

  // ---- Finding actions (accept / dismiss) ---------------------------------
  for (const action of FINDING_ACTIONS) {
    app.post(`/findings/:id/${action}`, { schema: { params: IdParams } }, async (req) => {
      const { workspaceId } = await getContext(container, req);
      const result = await service.actOnFinding(workspaceId, req.params.id, action);
      return result;
    });
  }
}

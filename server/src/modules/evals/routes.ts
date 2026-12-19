import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  EvalCaseArchive, EvalCaseConfirm, EvalCaseDetail, EvalCaseEdit, EvalCaseSummary, EvalConversion, EvalDatasetOwner,
  EvalDatasetRunDetail, EvalDatasetRunSummary, EvalFindingPreview, EvalManualCase, EvalManualCasePreview,
  EvalManualCasePreviewInput, EvalRunOptions,
  EvalRunPage, EvalRunPreview, EvalRunStart, L06ExperimentView, L06Settings, L06SettingsView, L06Start,
} from '@devdigest/shared';
import { getContext } from '../_shared/context.js';
import { IdParams } from '../_shared/schemas.js';

const writeRate = { rateLimit: { max: 15, timeWindow: '1 minute' } };

export default async function evalRoutes(base: FastifyInstance) {
  const app = base.withTypeProvider<ZodTypeProvider>();
  const { container } = app;
  const { cases, runs, worker, l06 } = container.evals;
  const actor = (req: Parameters<typeof getContext>[1]) => getContext(container, req);

  app.get('/findings/:id/eval-case-preview', { schema: { params: IdParams, response: { 200: EvalFindingPreview } } },
    async (req) => cases.preview(await actor(req), req.params.id));
  app.post('/findings/:id/eval-cases', { schema: { params: IdParams, body: EvalConversion, response: { 200: EvalCaseDetail } } },
    async (req) => cases.convert(await actor(req), req.params.id, req.body));
  app.get('/eval/cases', { schema: { querystring: EvalDatasetOwner, response: { 200: z.array(EvalCaseSummary) } } },
    async (req) => cases.list(await actor(req), req.query));
  app.get('/eval/cases/:id', { schema: { params: IdParams, response: { 200: EvalCaseDetail } } },
    async (req) => cases.detail(await actor(req), req.params.id));
  app.post('/eval/cases/preview', { config: writeRate, schema: {
    body: EvalManualCasePreviewInput, response: { 200: EvalManualCasePreview },
  } }, async (req) => cases.previewManual(await actor(req), req.body));
  app.post('/eval/cases', { schema: { body: EvalManualCase, response: { 201: EvalCaseDetail } } },
    async (req, reply) => reply.status(201).send(await cases.create(await actor(req), req.body)));
  app.patch('/eval/cases/:id', { schema: { params: IdParams, body: EvalCaseEdit, response: { 200: EvalCaseDetail } } },
    async (req) => cases.edit(await actor(req), req.params.id, req.body));
  app.post('/eval/cases/:id/confirm', { schema: { params: IdParams, body: EvalCaseConfirm, response: { 200: EvalCaseDetail } } },
    async (req) => cases.confirm(await actor(req), req.params.id, req.body));
  app.patch('/eval/cases/:id/archive', { schema: { params: IdParams, body: EvalCaseArchive, response: { 200: EvalCaseDetail } } },
    async (req) => cases.archive(await actor(req), req.params.id, req.body));
  app.get('/skills/:id/eval-reviewers', { schema: { params: IdParams, response: {
    200: z.array(z.object({ id: z.string().uuid(), name: z.string() })),
  } } }, async (req) => runs.agents(await actor(req), req.params.id));
  app.post('/agents/:id/eval-runs/preview', { config: writeRate, schema: {
    params: IdParams, body: EvalRunOptions, response: { 200: EvalRunPreview },
  } }, async (req) => runs.preview(await actor(req), req.params.id, req.body));
  app.post('/agents/:id/eval-runs', { config: writeRate, schema: {
    params: IdParams, body: EvalRunStart, response: { 202: EvalDatasetRunSummary },
  } }, async (req, reply) => reply.status(202).send(await runs.start(await actor(req), req.params.id, req.body)));
  app.get('/eval/runs', { schema: {
    querystring: EvalDatasetOwner.partial().extend({ cursor: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/).optional() })
      .refine((query) => Boolean(query.kind) === Boolean(query.id), 'Select both owner kind and id'),
    response: { 200: EvalRunPage },
  } }, async (req) => {
    const { kind, id, cursor } = req.query;
    return runs.list(await actor(req), kind && id ? { kind, id } : undefined, cursor);
  });
  app.get('/eval/runs/:id', { schema: { params: IdParams, response: { 200: EvalDatasetRunDetail } } },
    async (req) => runs.detail(await actor(req), req.params.id));

  app.get('/settings/l06', { schema: { response: { 200: L06SettingsView } } },
    async (req) => l06.settings(await actor(req)));
  app.put('/settings/l06', { config: writeRate, schema: { body: L06Settings, response: { 200: L06SettingsView } } },
    async (req) => l06.saveSettings(await actor(req), req.body));
  app.get('/eval/l06', { schema: { response: { 200: L06ExperimentView } } },
    async (req) => l06.latest(await actor(req)));
  app.post('/eval/l06', { config: writeRate, schema: { body: L06Start, response: { 202: L06ExperimentView } } },
    async (req, reply) => reply.status(202).send(await l06.start(await actor(req), req.body)));

  let timer: ReturnType<typeof setInterval> | undefined;
  let pending: Promise<void> | undefined;
  const recover = () => pending ??= Promise.allSettled([worker.recover(), l06.recover()])
    .then((results) => {
      if (results.some((result) => result.status === 'rejected')) app.log.warn('Eval run recovery failed');
    })
    .finally(() => { pending = undefined; });
  app.addHook('onReady', async () => {
    await recover();
    timer = setInterval(() => void recover(), 30_000);
    timer.unref();
  });
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer);
    await pending;
  });
}

import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { PrBriefResponse } from '@devdigest/shared';
import { getContext } from '../_shared/context.js';
import { IdParams } from '../_shared/schemas.js';
import { createBriefService } from './composition.js';

const briefRoutes: FastifyPluginAsync = async (appBase) => {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const service = createBriefService(app.container);

  app.get('/pulls/:id/brief', {
    schema: { params: IdParams, response: { 200: PrBriefResponse } },
  }, async (req, reply) => {
    const { workspaceId } = await getContext(app.container, req);
    reply.header('Cache-Control', 'no-store');
    const state = await service.read({ workspaceId, prId: req.params.id });
    req.log.info({ prId: req.params.id, saved: !!state.brief, status: state.generation.status }, 'Read PR brief');
    return state;
  });

  app.post('/pulls/:id/brief', {
    schema: { params: IdParams, response: { 202: z.object({ accepted: z.literal(true) }) } },
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const { workspaceId } = await getContext(app.container, req);
    await service.start({ workspaceId, prId: req.params.id }, (data) =>
      req.log.info({ prId: req.params.id, ...data }, 'PR brief generation'));
    return reply.code(202).send({ accepted: true });
  });
};

export default briefRoutes;

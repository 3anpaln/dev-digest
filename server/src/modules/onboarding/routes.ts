import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { OnboardingAttempt, OnboardingPage } from '@devdigest/shared';
import { getContext } from '../_shared/context.js';

export default async function onboardingRoutes(appBase: FastifyInstance) {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const { container } = app;
  const params = z.object({ repoId: z.string().uuid() });
  const root = '/repos/:repoId/onboarding';

  app.get(root, {
    schema: { params, response: { 200: OnboardingPage } },
  }, async (req) => {
    const actor = await getContext(container, req);
    return container.onboarding.read(actor, req.params.repoId);
  });

  app.post(`${root}/generate`, {
    schema: { params, response: { 202: OnboardingAttempt } },
  }, async (req, reply) => {
    const actor = await getContext(container, req);
    const attempt = await container.onboarding.generate(actor, req.params.repoId);
    return reply.status(202).send(attempt);
  });
}

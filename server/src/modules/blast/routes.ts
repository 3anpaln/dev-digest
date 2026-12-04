import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { BlastRadiusResponse } from '@devdigest/shared';
import { getContext } from '../_shared/context.js';
import { IdParams } from '../_shared/schemas.js';
import { buildBlastRadius, readSavedBlast } from './service.js';

export default async function blastRoutes(appBase: FastifyInstance) {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const { container } = app;

  app.get('/pulls/:id/blast', {
    schema: { params: IdParams, response: { 200: BlastRadiusResponse } },
  }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    const { pull, result: savedResult } = await readSavedBlast(container, workspaceId, req.params.id);

    let { files, complete } = pull;
    if (!complete) {
      try {
        const github = await container.github();
        const detail = await github.getPullRequest({ owner: pull.owner, name: pull.name }, pull.number);
        files = [...new Set(detail.files.map((file) => file.path))];
        complete = files.length === detail.files_count;
      } catch {
        req.log.info({ prId: req.params.id }, 'PR file refresh unavailable for blast radius');
      }
    }

    const result = savedResult ?? await container.repoIntel.getBlastRadius(pull.repoId, files);
    req.log.info({
      prId: req.params.id,
      repoId: pull.repoId,
      source: result.indexedSha ? 'persisted_index' : 'unavailable',
      indexStatus: result.indexStatus,
      reason: result.reason,
    }, 'Read blast radius');
    return buildBlastRadius(result, complete);
  });
}

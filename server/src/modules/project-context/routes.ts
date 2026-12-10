import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  ProjectContextCatalog, ProjectContextDocument, ProjectContextDraft, ProjectContextDraftInput,
  ProjectContextEstimate, ProjectContextEstimateInput, ProjectContextSelection, ProjectContextTargetType,
} from '@devdigest/shared';
import { getContext } from '../_shared/context.js';
import { DOCUMENT_LIMIT, MAX_PATH_LENGTH } from './policy.js';

const Id = z.string().uuid();
const RepoParams = z.object({ repoId: Id });
const TargetParams = RepoParams.extend({ targetType: ProjectContextTargetType, targetId: Id });
const Path = z.string().min(1).max(MAX_PATH_LENGTH);
const PathQuery = z.object({ path: Path });
const RevisionQuery = z.object({ pullId: Id.optional() });
const CatalogQuery = RevisionQuery.extend({ view: z.literal('library').optional() });
const Model = z.string().min(1).max(256);
const DocumentQuery = PathQuery.merge(RevisionQuery).extend({ model: Model.optional() });
const Paths = z.array(Path);
const EstimateBody = ProjectContextEstimateInput.extend({
  paths: Paths,
  model: Model.optional(),
  provider: z.enum(['openai', 'anthropic', 'openrouter']).optional(),
  pullId: Id.optional(),
  agentId: Id.optional(),
  skillIds: z.array(Id).max(5_000).optional(),
});
const DraftBody = ProjectContextDraftInput.extend({
  path: Path,
  base_revision: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).nullable(),
});
const DraftDestination = DraftBody.pick({ path: true, base_revision: true });
const root = '/repos/:repoId/context';

export default async function projectContextRoutes(appBase: FastifyInstance) {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const { container } = app;
  const context = async (request: Parameters<typeof getContext>[1], repoId: string) => {
    const actor = await getContext(container, request);
    return [{ workspaceId: actor.workspaceId, repoId }, actor] as const;
  };

  app.get(root, { schema: { params: RepoParams, querystring: CatalogQuery, response: { 200: ProjectContextCatalog } } }, async (req) => {
    return container.projectContext.catalog(...await context(req, req.params.repoId), req.query.pullId, req.query.view === 'library');
  });
  app.post(`${root}/reindex`, { schema: { params: RepoParams, response: { 200: ProjectContextCatalog } } }, async (req) => {
    return container.projectContext.reindex(...await context(req, req.params.repoId));
  });
  app.get(`${root}/document`, { schema: { params: RepoParams, querystring: DocumentQuery, response: { 200: ProjectContextDocument } } }, async (req) => {
    const { path, model, pullId } = req.query;
    return container.projectContext.preview(...await context(req, req.params.repoId), path, model, pullId);
  });
  app.post(`${root}/estimate`, { schema: { params: RepoParams, body: EstimateBody, response: { 200: ProjectContextEstimate } } }, async (req, reply) => {
    const abort = new AbortController();
    const onClose = () => abort.abort();
    reply.raw.once('close', onClose);
    try {
      return await container.projectContext.estimate(...await context(req, req.params.repoId), req.body, abort.signal);
    } catch (error) {
      if (!abort.signal.aborted || error !== abort.signal.reason) throw error;
      return reply.hijack();
    } finally {
      reply.raw.off('close', onClose);
    }
  });

  const selectionPath = `${root}/attachments/:targetType/:targetId`;
  app.get(selectionPath, { schema: { params: TargetParams, response: { 200: ProjectContextSelection } } }, async (req) => {
    const { repoId, targetType, targetId } = req.params;
    return container.projectContext.selection(...await context(req, repoId), targetType, targetId);
  });
  app.put(selectionPath, { schema: { params: TargetParams, body: ProjectContextSelection.extend({ paths: Paths }), response: { 200: ProjectContextSelection } } }, async (req) => {
    const { repoId, targetType, targetId } = req.params;
    return container.projectContext.saveSelection(...await context(req, repoId), targetType, targetId, req.body.paths);
  });

  app.get(`${root}/drafts`, { schema: { params: RepoParams, response: { 200: z.array(ProjectContextDraft) } } }, async (req) => {
    return container.projectContext.listDrafts(...await context(req, req.params.repoId));
  });
  app.get(`${root}/drafts/document`, { schema: { params: RepoParams, querystring: PathQuery, response: { 200: ProjectContextDraft } } }, async (req) => {
    return container.projectContext.draft(...await context(req, req.params.repoId), req.query.path);
  });
  app.post(`${root}/drafts/validate`, { schema: { params: RepoParams, body: DraftDestination, response: { 200: PathQuery } } }, async (req) => {
    const { path, base_revision } = req.body;
    return container.projectContext.validateDraft(...await context(req, req.params.repoId), path, base_revision);
  });
  // JSON escaping can expand each source byte into a six-byte Unicode escape.
  app.put(`${root}/drafts`, { bodyLimit: DOCUMENT_LIMIT * 6 + MAX_PATH_LENGTH * 6 + 1_024,
    schema: { params: RepoParams, body: DraftBody, response: { 200: ProjectContextDraft } },
  }, async (req) => {
    const { path, content, base_revision: baseRevision, version } = req.body;
    return container.projectContext.saveDraft(...await context(req, req.params.repoId), { path, content, baseRevision }, version);
  });
}

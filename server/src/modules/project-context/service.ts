import { serializeProjectContext } from '@devdigest/reviewer-core';
import type { ProjectContextCatalog } from '@devdigest/shared';
import { AppError, NotFoundError, ValidationError } from '../../platform/errors.js';
import type { ProjectContextModelBudgets } from './model-budget.js';
import { DOCUMENT_LIMIT, MAX_CONTEXT_BYTES, type DocumentPolicy, validRevision } from './policy.js';
import type {
  ContextStore, ContextTokenCounter, DocumentRead, DraftRecord, ModelProvider, ProjectActor,
  ProjectContextGit, ProjectRepository, ProjectScope, TargetType,
} from './ports.js';

interface EstimateRequest {
  paths: string[];
  provider?: ModelProvider;
  model?: string;
  agentId?: string;
  skillIds?: string[];
  pullId?: string;
}

interface EffectiveAttachment {
  path: string;
  source: { kind: 'agent' | 'skill'; name?: string };
}

const CACHE_BYTES = 8 * 1024 * 1024;
export function projectContextProcessingBudget(paths: readonly string[], remediation = 'Reduce the attachments and try again.') {
  const selectionLimit = (message: string) =>
    new AppError('project_context_selection_too_large', `${message} ${remediation}`, 422);
  if (paths.length > 5_000) {
    throw selectionLimit('Project Context accepts up to 5,000 attachments.');
  }
  // Reserve space for escaped labels and delimiters, including for empty or unreadable blobs.
  let bytes = paths.reduce((total, path) => total + 64 + 6 * Buffer.byteLength(path, 'utf8'), 0);
  const check = () => {
    if (bytes > MAX_CONTEXT_BYTES) throw selectionLimit('Project Context exceeds the 16 MiB document-processing limit.');
  };
  check();
  return (content: string) => {
    bytes += Buffer.byteLength(content, 'utf8');
    check();
  };
}
const CACHE_ENTRIES = 256;
const CONCURRENT_ESTIMATES = 4;
const CATALOG_SUMMARY_CACHE_ENTRIES = 32;
const CONCURRENT_CATALOG_SCANS = 4;
type CatalogSummary = NonNullable<ProjectContextCatalog['summary']>;

export class ProjectContextService {
  private readonly blobs = new Map<string, { content: string; bytes: number }>();
  private readonly reading = new Map<string, Promise<DocumentRead>>();
  private cachedBytes = 0;
  private activeEstimates = 0;
  private readonly catalogSummaries = new Map<string, CatalogSummary>();
  private readonly catalogScans = new Map<string, Promise<CatalogSummary>>();

  constructor(
    private readonly store: ContextStore,
    private readonly git: ProjectContextGit,
    private readonly policy: DocumentPolicy,
    private readonly tokenizer: ContextTokenCounter,
    private readonly budgets: ProjectContextModelBudgets,
  ) {}

  async catalog(scope: ProjectScope, actor: ProjectActor, pullId?: string, includeSummary = false) {
    return this.loadCatalog(scope, actor, pullId, includeSummary, false);
  }

  async reindex(scope: ProjectScope, actor: ProjectActor) {
    return this.loadCatalog(scope, actor, undefined, true, true);
  }

  private async loadCatalog(scope: ProjectScope, actor: ProjectActor, pullId: string | undefined,
    includeSummary: boolean, refresh: boolean): Promise<ProjectContextCatalog> {
    const { project, canEdit } = await this.authorize(scope, actor);
    const revision = await this.revision(scope, project, pullId);
    const paths = await this.git.listPaths(project, revision).catch(() => { throw unavailableRevision(revision); });
    const catalog = { revision, ...this.policy.discover(fullName(project), paths), can_edit: canEdit };
    if (!includeSummary) return catalog;

    const [summary, attachments] = await Promise.all([
      this.catalogSummary(scope, project, revision, catalog.documents.map(({ path }) => path), refresh),
      this.store.agentAttachments(scope),
    ]);
    const agentsByPath = new Map(catalog.documents.map(({ path }) => [path, new Map<string, { id: string; name: string }>()]));
    for (const { id, name, paths: attached } of attachments) {
      const agent = { id, name };
      for (const path of attached) agentsByPath.get(path)?.set(id, agent);
    }
    return {
      ...catalog, summary,
      documents: catalog.documents.map((document) => ({
        ...document,
        used_by: [...agentsByPath.get(document.path)!.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
      })),
    };
  }

  private async catalogSummary(scope: ProjectScope, project: ProjectRepository, revision: string, paths: string[], refresh: boolean) {
    const key = JSON.stringify([scope.workspaceId, scope.repoId, revision]);
    const active = this.catalogScans.get(key);
    if (active) return active;
    const cached = this.catalogSummaries.get(key);
    if (cached && !refresh) return cached;
    if (this.catalogScans.size >= CONCURRENT_CATALOG_SCANS) {
      throw new AppError('project_context_catalog_busy', 'Project Context is scanning other catalogs. Try again in a moment.', 429);
    }
    const scan = this.countCatalog(scope, project, revision, paths).then((summary) => {
      this.catalogSummaries.delete(key);
      if (this.catalogSummaries.size >= CATALOG_SUMMARY_CACHE_ENTRIES) {
        this.catalogSummaries.delete(this.catalogSummaries.keys().next().value!);
      }
      this.catalogSummaries.set(key, summary);
      return summary;
    }).finally(() => this.catalogScans.delete(key));
    this.catalogScans.set(key, scan);
    return scan;
  }

  private async countCatalog(scope: ProjectScope, project: ProjectRepository, revision: string, paths: string[]): Promise<CatalogSummary> {
    let totalTokens = 0;
    let countedDocuments = 0;
    let bytes = 0;
    for (let start = 0; start < paths.length && bytes < MAX_CONTEXT_BYTES; start += 12) {
      const reads = await Promise.all(paths.slice(start, start + 12).map(async (path) => ({
        path, result: await this.findBlob(scope, project, revision, path),
      })));
      for (const { path, result } of reads) {
        if (result.status !== 'found') continue;
        bytes += Buffer.byteLength(result.content, 'utf8');
        if (bytes > MAX_CONTEXT_BYTES) break;
        const [document] = serializeProjectContext([{ path, content: result.content }]).documents;
        totalTokens += this.countTokens(undefined, document!.content).tokens;
        countedDocuments++;
      }
    }
    return { total_tokens: totalTokens, counted_documents: countedDocuments, updated_at: new Date().toISOString() };
  }

  async preview(scope: ProjectScope, actor: ProjectActor, path: string, model?: string, pullId?: string) {
    const { project } = await this.authorize(scope, actor);
    const revision = await this.revision(scope, project, pullId);
    const document = await this.resolve(scope, project, revision, path);
    const [included] = serializeProjectContext([document]).documents;
    return { ...document, revision, ...this.countTokens(model, included!.content) };
  }

  async selection(scope: ProjectScope, actor: ProjectActor, type: TargetType, id: string) {
    await this.authorize(scope, actor);
    await this.assertTarget(scope, type, id);
    return { paths: await this.selectedPaths(scope, type, id) };
  }

  async saveSelection(scope: ProjectScope, actor: ProjectActor, type: TargetType, id: string, selection: string[]) {
    const { project } = await this.authorize(scope, actor, true);
    await this.assertTarget(scope, type, id);
    const paths = [...new Set(selection)];
    projectContextProcessingBudget(paths);
    const prior = new Set(await this.selectedPaths(scope, type, id));
    const added = paths.filter((path) => !prior.has(path));
    if (added.length) {
      const revision = await this.revision(scope, project);
      for (const path of added) {
        this.assertPath(project, path);
        const document = await this.findBlob(scope, project, revision, path);
        if (document.status === 'missing' || document.status === 'non_file') throw unusableDocument(path, revision, document);
      }
    }
    await this.store.saveSelection(scope, type, id, paths);
    return { paths };
  }

  async estimate(scope: ProjectScope, actor: ProjectActor, input: EstimateRequest, signal?: AbortSignal) {
    const { project } = await this.authorize(scope, actor);
    signal?.throwIfAborted();
    if (this.activeEstimates >= CONCURRENT_ESTIMATES) {
      throw new AppError('project_context_estimate_busy', 'Project Context is calculating other estimates. Try again in a moment.', 429);
    }
    this.activeEstimates++;
    try {
      return await this.estimateSelection(scope, project, input, signal);
    } finally {
      this.activeEstimates--;
    }
  }

  private async estimateSelection(scope: ProjectScope, project: ProjectRepository, input: EstimateRequest, signal: AbortSignal | undefined) {
    const agent = input.agentId ? await this.store.agent(scope, input.agentId) : undefined;
    if (input.agentId && !agent) throw new NotFoundError('Agent not found.');
    const provider = input.provider ?? agent?.provider;
    const model = input.model ?? agent?.model;
    const selection = input.agentId || input.skillIds?.length
      ? await this.store.selections(scope, input.agentId, input.skillIds) : undefined;
    const paths = [...new Set(input.paths.concat(selection?.enabledSkillIds.flatMap((id) => selection.skillPaths.get(id) ?? []) ?? []))];
    const countDocumentBytes = projectContextProcessingBudget(paths);

    const issues: { path: string; message: string }[] = [];
    const budgetPromise = this.modelBudget(provider, model);
    let revision: string | null = null;
    try {
      revision = await this.revision(scope, project, input.pullId);
    } catch (err) {
      if (!(err instanceof AppError) || err.code !== 'project_context_revision_unavailable') throw err;
      issues.push(...paths.map((path) => ({ path, message: err.message })));
    }

    const resolved: { path: string; content: string }[] = [];
    if (revision) {
      const actualRevision = revision;
      for (let start = 0; start < paths.length; start += 12) {
        signal?.throwIfAborted();
        const batch = await Promise.all(paths.slice(start, start + 12).map(async (path) => {
          try {
            return await this.resolve(scope, project, actualRevision, path);
          } catch (err) {
            if (!(err instanceof AppError)) throw err;
            return { path, message: err.message };
          }
        }));
        for (const document of batch) {
          if ('content' in document) {
            countDocumentBytes(document.content);
            resolved.push(document);
          } else {
            issues.push(document);
          }
        }
      }
    }
    signal?.throwIfAborted();
    const { block, documents } = serializeProjectContext(resolved);
    const count = this.countTokens(model, block ?? '');
    const budget = await budgetPromise;
    signal?.throwIfAborted();
    return {
      revision, ...count, input_limit: budget.inputLimit, advisory_threshold: budget.advisoryThreshold, issues,
      documents: documents.map(({ path, content }) => ({ path, tokens: this.countTokens(model, content).tokens })),
    };
  }

  async listDrafts(scope: ProjectScope, actor: ProjectActor) {
    await this.authorize(scope, actor);
    return (await this.store.listDrafts(scope, actor.userId)).map(toDraft);
  }

  async draft(scope: ProjectScope, actor: ProjectActor, path: string) {
    await this.authorize(scope, actor);
    const draft = await this.store.draft(scope, actor.userId, path);
    if (!draft) throw new NotFoundError('Draft not found.');
    return toDraft(draft);
  }

  async validateDraft(scope: ProjectScope, actor: ProjectActor, path: string, baseRevision: string | null) {
    const { project } = await this.authorize(scope, actor, true);
    if (await this.store.draft(scope, actor.userId, path)) {
      throw draftConflict('You already have a draft at this path. Open it from the drafts list.');
    }
    await this.validateDraftDestination(scope, project, path, baseRevision);
    return { path };
  }

  async saveDraft(scope: ProjectScope, actor: ProjectActor, data: Omit<DraftRecord, 'version'>, version: number | null) {
    const { project } = await this.authorize(scope, actor, true);
    if (Buffer.byteLength(data.content, 'utf8') > DOCUMENT_LIMIT) {
      throw new ValidationError('A Markdown draft can contain at most 256 KiB.');
    }
    if (data.content.includes('\0')) throw new ValidationError('A Markdown draft must contain text.');
    this.assertPath(project, data.path);
    if (version === null) await this.validateDraftDestination(scope, project, data.path, data.baseRevision);
    // Database errors can include query parameters, including the entire draft.
    const draft = await this.store.saveDraft(scope, actor.userId, data, version).catch(() => {
      throw new AppError('project_context_draft_save_failed', 'The draft could not be saved. Keep your edit open and try again.', 503);
    });
    if (!draft) throw draftConflict('This draft was saved elsewhere. Reopen the saved version to resolve the conflict.');
    return toDraft(draft);
  }

  async captureSelection(workspaceId: string, repoId: string, agentId: string, skills: readonly { id: string; name: string }[]): Promise<EffectiveAttachment[]> {
    const scope = { workspaceId, repoId };
    await this.project(scope);
    const { agentPaths, skillPaths, enabledSkillIds } = await this.store.selections(scope, agentId, skills.map(({ id }) => id));
    const skillNames = new Map(skills.map(({ id, name }) => [id, name]));
    const results = new Map<string, EffectiveAttachment>();
    for (const path of agentPaths) results.set(path, { path, source: { kind: 'agent' } });
    for (const id of enabledSkillIds) {
      for (const path of skillPaths.get(id) ?? []) {
        if (!results.has(path)) results.set(path, { path, source: { kind: 'skill', name: skillNames.get(id) } });
      }
    }
    return [...results.values()];
  }

  async readDocument(workspaceId: string, repoId: string, revision: string, path: string) {
    const scope = { workspaceId, repoId };
    return this.resolve(scope, await this.project(scope), revision, path);
  }

  countTokens(model: string | undefined, text: string) {
    return this.tokenizer.count(model, text);
  }

  modelBudget(provider: ModelProvider | undefined, model: string | undefined) {
    return this.budgets.limits(provider, model);
  }

  private async project(scope: ProjectScope) {
    const project = await this.store.project(scope);
    if (!project) throw new NotFoundError('Project not found.');
    return project;
  }

  private async authorize(scope: ProjectScope, actor: ProjectActor, write = false) {
    if (scope.workspaceId !== actor.workspaceId) throw new NotFoundError('Project not found.');
    const [project, role] = await Promise.all([this.project(scope), this.store.membership(actor)]);
    if (!role) throw new NotFoundError('Project not found.');
    const canEdit = role === 'owner' || role === 'member';
    if (write && !canEdit) throw new AppError('project_context_read_only', 'You do not have permission to edit this project.', 403);
    return { project, canEdit };
  }

  private async revision(scope: ProjectScope, project: ProjectRepository, pullId?: string) {
    if (pullId) {
      const base = await this.store.pullBase(scope, pullId);
      if (!base) throw new NotFoundError('Pull request not found in this project.');
      if (!base.revision || !validRevision(base.revision)) throw unavailableRevision(base.revision);
      this.requireClone(project, base.revision);
      return base.revision;
    }
    this.requireClone(project);
    const revision = await this.git.defaultRevision(project).catch(() => undefined);
    if (!revision || !validRevision(revision)) {
      throw new AppError('project_context_revision_unavailable', 'The synced default branch is unavailable. Sync the project and try again.', 409);
    }
    return revision;
  }

  private assertPath(project: ProjectRepository, path: string) {
    const type = this.policy.typeOf(fullName(project), path);
    if (!type) {
      throw new AppError('project_context_document_ineligible', `“${path}” is outside the configured Markdown roots or is an invalid path.`, 422);
    }
    return type;
  }

  private async resolve(scope: ProjectScope, project: ProjectRepository, revision: string, path: string) {
    const type = this.assertPath(project, path);
    const result = await this.findBlob(scope, project, revision, path);
    if (result.status !== 'found') throw unusableDocument(path, revision, result);
    return { path, type, content: result.content };
  }

  private findBlob(scope: ProjectScope, project: ProjectRepository, revision: string, path: string): Promise<DocumentRead> {
    if (!validRevision(revision)) throw unavailableRevision(revision);
    this.requireClone(project, revision);
    const key = JSON.stringify([scope.workspaceId, scope.repoId, revision, path]);
    const cached = this.blobs.get(key);
    if (cached) {
      this.blobs.delete(key);
      this.blobs.set(key, cached);
      return Promise.resolve({ status: 'found', content: cached.content });
    }
    const reading = this.reading.get(key);
    if (reading) return reading;
    const pending = this.git.read(project, revision, path, DOCUMENT_LIMIT)
      .catch(() => { throw unavailableRevision(revision); })
      .then((result) => {
        if (result.status === 'found') this.cacheBlob(key, result.content);
        return result;
      }).finally(() => this.reading.delete(key));
    this.reading.set(key, pending);
    return pending;
  }

  private cacheBlob(key: string, content: string) {
    const bytes = content.length * 2;
    while (this.cachedBytes + bytes > CACHE_BYTES || this.blobs.size >= CACHE_ENTRIES) {
      const first = this.blobs.keys().next().value;
      if (first === undefined) return;
      this.cachedBytes -= this.blobs.get(first)!.bytes;
      this.blobs.delete(first);
    }
    this.blobs.set(key, { content, bytes });
    this.cachedBytes += bytes;
  }

  private requireClone(project: ProjectRepository, revision?: string): void {
    if (this.git.ready(project)) return;
    const source = revision ? `Revision ${revision} is unavailable.` : 'The synced default branch is unavailable.';
    throw new AppError('project_context_revision_unavailable', `${source} Sync this project and try again.`, 409);
  }

  private async assertTarget(scope: ProjectScope, type: TargetType, id: string) {
    const exists = type === 'agent' ? !!await this.store.agent(scope, id) : (await this.store.visibleSkills(scope, [id])).length > 0;
    if (!exists) throw new NotFoundError(type === 'agent' ? 'Agent not found.' : 'Skill not found.');
  }

  private async selectedPaths(scope: ProjectScope, type: TargetType, id: string) {
    if (type === 'agent') return (await this.store.selections(scope, id, [])).agentPaths;
    return (await this.store.selections(scope, undefined, [id])).skillPaths.get(id) ?? [];
  }

  private async validateDraftDestination(scope: ProjectScope, project: ProjectRepository, path: string, baseRevision: string | null) {
    this.assertPath(project, path);
    const revision = await this.revision(scope, project);
    const document = await this.findBlob(scope, project, revision, path);
    if (baseRevision === null) {
      if (document.status !== 'missing') throw draftConflict('This path already exists in the published revision. Open it to edit.');
      return;
    }
    if (baseRevision !== revision) throw draftConflict('The published revision changed. Reopen the document to start from the current revision.');
    if (document.status !== 'found') throw unusableDocument(path, revision, document);
  }
}

function fullName(project: ProjectRepository): string {
  return `${project.owner}/${project.name}`;
}

function toDraft({ path, content, baseRevision, version }: DraftRecord) {
  return { path, content, base_revision: baseRevision, version };
}

function draftConflict(message: string) {
  return new AppError('project_context_draft_conflict', message, 409);
}

function unavailableRevision(revision: string | null) {
  return new AppError('project_context_revision_unavailable',
    revision ? `Revision ${revision} is unavailable in the synced project. Sync the project and try again.`
      : 'The pull request base revision is unavailable. Refresh the pull request and try again.', 409);
}

function unusableDocument(path: string, revision: string, result: Exclude<DocumentRead, { status: 'found' }>) {
  switch (result.status) {
    case 'missing':
      return new AppError('project_context_document_missing', `“${path}” is absent at revision ${revision}.`, 404);
    case 'non_file':
      return new AppError('project_context_document_ineligible', `“${path}” is not a regular Markdown file at revision ${revision}.`, 422);
    case 'too_large':
      return new AppError('project_context_document_too_large', `“${path}” exceeds the 256 KiB document limit (${result.bytes} bytes).`, 422);
    case 'unreadable':
      return new AppError('project_context_document_unreadable', `“${path}” could not be read as UTF-8 Markdown at revision ${revision}.`, 422);
  }
}

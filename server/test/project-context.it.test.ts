import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { MockAuthProvider, MockGitClient } from '../src/adapters/mocks.js';
import * as tables from '../src/db/schema.js';
import { ProjectContextPersistence } from '../src/modules/project-context/persistence.js';
import { DOCUMENT_LIMIT, MAX_CONTEXT_BYTES } from '../src/modules/project-context/policy.js';
import { savePullSnapshot } from '../src/modules/pulls/snapshot.js';
import { loadConfig } from '../src/platform/config.js';
import { dockerAvailable, startPg, type PgFixture } from './helpers/pg.js';

const DEFAULT_SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const HEAD_SHA = 'c'.repeat(40);
const files = { 'specs/invariant.md': '# Default', 'docs/team.md': '# Team' };
const largeFile = 'x'.repeat(DOCUMENT_LIMIT);

class RevisionGit extends MockGitClient {
  async readProjectDocumentAt(_repo: { owner: string; name: string }, commit: string, path: string) {
    if (path.startsWith('docs/large-')) return { status: 'found' as const, content: largeFile };
    const content = path === 'specs/invariant.md' && commit === BASE_SHA ? '# Base invariant' : files[path as keyof typeof files];
    return content === undefined ? { status: 'missing' as const } : { status: 'found' as const, content };
  }
}

const suite = await dockerAvailable() ? describe : describe.skip;

suite('Project Context API with PostgreSQL', () => {
  let pg: PgFixture;
  let ownerApp: FastifyInstance;
  let editorApp: FastifyInstance;
  let viewerApp: FastifyInstance;
  let outsideApp: FastifyInstance;
  let repoId: string;
  let otherRepoId: string;
  let pendingRepoId: string;
  let pullId: string;
  let agentId: string;
  let skillId: string;
  let disabledSkillId: string;
  let workspaceId: string;
  let ownerId: string;
  let git: RevisionGit;
  const root = () => `/repos/${repoId}/context`;

  beforeAll(async () => {
    pg = await startPg();
    const { db } = pg.handle;
    const [workspace, outside, library] = await db.insert(tables.workspaces).values([
      { name: 'Context tests' }, { name: 'Other workspace' }, { id: '7bf44079-ec76-41ea-b58a-5dbde0eb210e', name: 'Shared Skills Library' },
    ]).returning();
    workspaceId = workspace!.id;
    const [owner, editor, viewer] = await db.insert(tables.users).values([
      { name: 'Owner', email: 'owner@example.test' }, { name: 'Editor', email: 'editor@example.test' },
      { name: 'Viewer', email: 'viewer@example.test' },
    ]).returning();
    ownerId = owner!.id;
    await db.insert(tables.workspaceMembers).values([
      { workspaceId, userId: owner!.id, role: 'owner' }, { workspaceId, userId: editor!.id, role: 'member' },
      { workspaceId, userId: viewer!.id, role: 'viewer' }, { workspaceId: outside!.id, userId: owner!.id, role: 'owner' },
    ]);
    git = new RevisionGit({ head: DEFAULT_SHA, files });
    const [repo, otherRepo, pendingRepo] = await db.insert(tables.repos).values([
      { workspaceId, owner: 'acme', name: 'one', fullName: 'acme/one', clonePath: git.clonePathFor({ owner: 'acme', name: 'one' }) },
      { workspaceId, owner: 'acme', name: 'two', fullName: 'acme/two', clonePath: git.clonePathFor({ owner: 'acme', name: 'two' }) },
      { workspaceId: outside!.id, owner: 'acme', name: 'one', fullName: 'acme/one' },
    ]).returning();
    repoId = repo!.id;
    otherRepoId = otherRepo!.id;
    pendingRepoId = pendingRepo!.id;
    const [pull] = await db.insert(tables.pullRequests).values({
      workspaceId, repoId, number: 14, title: 'Fake PR', author: 'dev', branch: 'head', base: 'main', headSha: HEAD_SHA,
    }).returning();
    pullId = pull!.id;
    await savePullSnapshot(db, workspaceId, pullId, {
      number: 14, title: 'Fake PR', author: 'dev', branch: 'head', base: 'main', base_sha: BASE_SHA, head_sha: HEAD_SHA,
      additions: 0, deletions: 0, files_count: 0, status: 'needs_review', files: [], commits: [],
    });
    const [agent] = await db.insert(tables.agents).values({
      workspaceId, name: 'Reviewer', provider: 'openai', model: 'unknown-model', systemPrompt: 'Review',
    }).returning();
    agentId = agent!.id;
    const [skill, disabledSkill] = await db.insert(tables.skills).values([
      { workspaceId: library!.id, name: 'Guidance', description: '', type: 'custom', source: 'manual', body: 'Rule' },
      { workspaceId: library!.id, name: 'Disabled', description: '', type: 'custom', source: 'manual', body: 'Rule', enabled: false },
    ]).returning();
    skillId = skill!.id;
    disabledSkillId = disabledSkill!.id;
    await db.insert(tables.agentSkills).values([{ agentId, skillId, order: 1 }, { agentId, skillId: disabledSkillId, order: 0 }]);
    const config = loadConfig({ NODE_ENV: 'test' });
    function app(user: typeof owner, scope: typeof workspace) {
      return buildApp({ config, db, overrides: { git, auth: new MockAuthProvider(user, scope) } });
    }
    [ownerApp, editorApp, viewerApp, outsideApp] = await Promise.all([
      app(owner!, workspace!), app(editor!, workspace!), app(viewer!, workspace!), app(owner!, outside!),
    ]);
  });

  afterAll(async () => {
    await Promise.all([ownerApp, editorApp, viewerApp, outsideApp].filter(Boolean).map((app) => app.close()));
    await pg?.stop();
  });

  it('scopes catalog, preview, and selection and resolves the saved PR base', async () => {
    expect((await ownerApp.inject({ url: root() })).json()).toEqual({
      revision: DEFAULT_SHA, capped: false, can_edit: true,
      documents: [{ path: 'docs/team.md', type: 'Docs' }, { path: 'specs/invariant.md', type: 'Specs' }],
    });
    const document = `${root()}/document?path=specs/invariant.md`;
    expect((await ownerApp.inject({ url: document })).json()).toMatchObject({ revision: DEFAULT_SHA, content: '# Default' });
    expect((await ownerApp.inject({ url: `${document}&pullId=${pullId}` })).json())
      .toMatchObject({ revision: BASE_SHA, content: '# Base invariant' });
    expect((await ownerApp.inject({ url: `/repos/${otherRepoId}/context/document?path=specs/invariant.md&pullId=${pullId}` })).statusCode).toBe(404);
    expect((await outsideApp.inject({ url: root() })).statusCode).toBe(404);
    expect((await outsideApp.inject({ url: document })).statusCode).toBe(404);
    const pending = `/repos/${pendingRepoId}/context`;
    expect((await outsideApp.inject({ url: pending })).statusCode).toBe(409);
    expect((await outsideApp.inject({ url: `${pending}/document?path=specs/invariant.md` })).statusCode).toBe(409);
    expect((await outsideApp.inject({ url: `${pending}/drafts` })).json()).toEqual([]);
    expect((await viewerApp.inject({ url: root() })).json().can_edit).toBe(false);

    const agent = `${root()}/attachments/agent/${agentId}`;
    const skill = `${root()}/attachments/skill/${skillId}`;
    const disabled = `${root()}/attachments/skill/${disabledSkillId}`;
    expect((await ownerApp.inject({ url: agent })).json()).toEqual({ paths: [] });
    expect((await viewerApp.inject({ method: 'PUT', url: agent, payload: { paths: [] } })).statusCode).toBe(403);
    expect((await outsideApp.inject({ method: 'PUT', url: skill, payload: { paths: [] } })).statusCode).toBe(404);
    expect((await ownerApp.inject({ method: 'PUT', url: skill, payload: { paths: ['specs/invariant.md', 'docs/team.md'] } })).statusCode).toBe(200);
    expect((await ownerApp.inject({ method: 'PUT', url: disabled, payload: { paths: ['docs/team.md'] } })).statusCode).toBe(200);
    expect((await ownerApp.inject({ method: 'PUT', url: agent, payload: { paths: ['docs/team.md'] } })).statusCode).toBe(200);
    expect((await ownerApp.inject({ method: 'PUT', url: agent, payload: { paths: ['docs/../hidden.md'] } })).statusCode).toBe(422);
    expect((await ownerApp.inject({ url: agent })).json()).toEqual({ paths: ['docs/team.md'] });
    expect((await ownerApp.inject({ url: `/repos/${otherRepoId}/context/attachments/skill/${skillId}` })).json()).toEqual({ paths: [] });

    const library = await viewerApp.inject({ url: `${root()}?view=library` });
    expect(library.statusCode).toBe(200);
    const reviewer = [{ id: agentId, name: 'Reviewer' }];
    expect(library.json()).toMatchObject({
      can_edit: false,
      documents: [{ path: 'docs/team.md', used_by: reviewer }, { path: 'specs/invariant.md', used_by: reviewer }],
      summary: { counted_documents: 2, total_tokens: 5, updated_at: expect.any(String) },
    });
    const other = await ownerApp.inject({ url: `/repos/${otherRepoId}/context?view=library` });
    expect(other.json().documents).toMatchObject([{ used_by: [] }, { used_by: [] }]);
    expect((await outsideApp.inject({ method: 'POST', url: `${root()}/reindex` })).statusCode).toBe(404);

    const branch = vi.spyOn(git, 'branchHead').mockResolvedValueOnce(HEAD_SHA);
    const paths = vi.spyOn(git, 'listTrackedSourcePaths').mockResolvedValueOnce(['specs/invariant.md']);
    try {
      const updated = await viewerApp.inject({ method: 'POST', url: `${root()}/reindex` });
      expect(updated.statusCode).toBe(200);
      expect(updated.json()).toMatchObject({
        revision: HEAD_SHA, documents: [{ path: 'specs/invariant.md', used_by: reviewer }],
        summary: { counted_documents: 1, total_tokens: 3 },
      });
    } finally {
      paths.mockRestore();
      branch.mockRestore();
    }

    const payload = { paths: [], agentId, pullId, skillIds: [disabledSkillId, skillId] };
    const estimate = await ownerApp.inject({ method: 'POST', url: `${root()}/estimate`, payload });
    expect(estimate.statusCode).toBe(200);
    expect(estimate.json()).toMatchObject({ revision: BASE_SHA, issues: [], documents: [{ path: 'specs/invariant.md' }, { path: 'docs/team.md' }] });
    const selection = await ownerApp.container.projectContext.captureSelection(workspaceId, repoId, agentId,
      [{ id: disabledSkillId, name: 'Disabled' }, { id: skillId, name: 'Guidance' }]);
    expect(selection).toEqual([
      { path: 'docs/team.md', source: { kind: 'agent' } }, { path: 'specs/invariant.md', source: { kind: 'skill', name: 'Guidance' } },
    ]);
    expect((await ownerApp.inject({ method: 'PUT', url: agent, payload: { paths: [] } })).json()).toEqual({ paths: [] });
    expect((await ownerApp.inject({ method: 'PUT', url: skill, payload: { paths: ['specs/invariant.md'] } })).statusCode).toBe(200);
    const changedUsage = await viewerApp.inject({ url: `${root()}?view=library` });
    expect(changedUsage.json()).toMatchObject({
      revision: DEFAULT_SHA,
      documents: [{ path: 'docs/team.md', used_by: [] }, { path: 'specs/invariant.md', used_by: reviewer }],
      summary: library.json().summary,
    });
  });

  it('keeps drafts private, checks duplicate destinations, and rejects stale saves', async () => {
    const url = `${root()}/drafts`;
    const payload = { path: 'specs/new.md', content: '# My draft\r\n', version: null, base_revision: null };
    const detail = `${url}/document?path=${payload.path}`;
    const validate = (path: string) => ownerApp.inject({ method: 'POST', url: `${url}/validate`, payload: { path, base_revision: null } });
    expect((await validate('specs/invariant.md')).statusCode).toBe(409);
    expect((await validate('not-configured/new.md')).statusCode).toBe(422);
    expect((await validate(payload.path)).statusCode).toBe(200);
    expect((await viewerApp.inject({ method: 'PUT', url, payload })).statusCode).toBe(403);
    expect((await ownerApp.inject({ method: 'PUT', url, payload })).json()).toEqual({ ...payload, version: 1 });
    expect((await validate(payload.path)).statusCode).toBe(409);
    expect((await ownerApp.inject({ url: detail })).json()).toEqual({ ...payload, version: 1 });
    expect((await editorApp.inject({ url })).json()).toEqual([]);
    expect((await editorApp.inject({ url: detail })).statusCode).toBe(404);
    expect((await editorApp.inject({ method: 'PUT', url, payload: { ...payload, version: 1 } })).statusCode).toBe(409);
    expect((await outsideApp.inject({ url })).statusCode).toBe(404);
    expect((await ownerApp.inject({ method: 'PUT', url, payload: { ...payload, content: '# Latest', version: 1 } })).json()).toMatchObject({ content: '# Latest', version: 2 });
    expect((await ownerApp.inject({ method: 'PUT', url, payload: { ...payload, version: 1 } })).statusCode).toBe(409);
    expect((await ownerApp.inject({ url: detail })).json()).toMatchObject({ content: '# Latest', version: 2 });

    const existing = { path: 'specs/invariant.md', content: '# Edited privately', version: null, base_revision: DEFAULT_SHA };
    expect((await ownerApp.inject({ method: 'PUT', url, payload: existing })).json()).toEqual({ ...existing, version: 1 });
    expect((await ownerApp.inject({ url: `${root()}/document?path=${existing.path}` })).json().content).toBe('# Default');
  });

  it('stops obsolete estimates before reading the next batch of files', async () => {
    const abort = new AbortController();
    const obsolete = new Error('Estimate superseded');
    const read = vi.spyOn(git, 'readProjectDocumentAt').mockImplementation(async () => {
      abort.abort(obsolete);
      return { status: 'found', content: '# Unused Markdown' };
    });
    try {
      const paths = Array.from({ length: 24 }, (_, index) => `docs/cancelled-${index}.md`);
      await expect(ownerApp.container.projectContext.estimate(
        { workspaceId, repoId }, { workspaceId, userId: ownerId }, { paths }, abort.signal,
      )).rejects.toBe(obsolete);
      expect(read).toHaveBeenCalledTimes(12);
    } finally {
      read.mockRestore();
    }
    expect((await ownerApp.inject({ method: 'POST', url: `${root()}/estimate`, payload: { paths: ['docs/team.md'] } })).statusCode).toBe(200);
  });

  it('rejects oversized selections before tokenizing and returns safe draft write errors', async () => {
    const paths = Array.from({ length: MAX_CONTEXT_BYTES / DOCUMENT_LIMIT + 1 }, (_, i) => `docs/large-${i}.md`);
    const tokenizer = vi.spyOn(ownerApp.container.projectContext, 'countTokens');
    try {
      const estimate = await ownerApp.inject({ method: 'POST', url: `${root()}/estimate`, payload: { paths, model: 'gpt-4o' } });
      expect(estimate.statusCode).toBe(422);
      expect(estimate.json().error.code).toBe('project_context_selection_too_large');
      expect(tokenizer).not.toHaveBeenCalled();
    } finally {
      tokenizer.mockRestore();
    }

    const content = '# Private body on failed save';
    const persistence = vi.spyOn(ProjectContextPersistence.prototype, 'saveDraft')
      .mockRejectedValueOnce(new Error(`Failed SQL parameters: ${content}`));
    try {
      const response = await ownerApp.inject({
        method: 'PUT', url: `${root()}/drafts`, payload: { path: 'docs/failed.md', content, base_revision: null, version: null },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json().error.code).toBe('project_context_draft_save_failed');
      expect(response.body).not.toContain(content);
    } finally {
      persistence.mockRestore();
    }
  });
});

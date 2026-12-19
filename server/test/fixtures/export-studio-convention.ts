import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { buildApp } from '../../src/app.js';
import { MockGitClient, MockLLMProvider } from '../../src/adapters/mocks.js';
import { repos } from '../../src/db/schema.js';
import { seed } from '../../src/db/seed.js';
import { loadConfig } from '../../src/platform/config.js';
import { startPg } from '../helpers/pg.js';

// Reproduce the exported Studio skill using PostgreSQL and pinned public Git blobs.
// Only the extraction model is scripted to make the maintainer-approved rule reproducible.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const destination = fileURLToPath(new URL('../../../evals/skills/studio-conventions/snapshot.md', import.meta.url));
const commit = '988454f42b8d343c89b6d727f3511de283c2ad1e';
const branch = 'feature/eval-pipeline';
const directory = 'client/src/app/repos/[repoId]/pulls/[number]';
const path = directory + '/page.tsx';
const body = execFileSync('git', ['show', `${commit}:${path}`], { cwd: root, encoding: 'utf8' });
const rule = 'On the PR detail page, key conditional sections with a section-specific prefix and the resolved PR ID. This keeps sibling React keys distinct and resets section state when the PR changes.';
const proposal = { rule, scope: directory + '/**', confidence: 0.95, evidence: [157, 161, 204].map((line) => ({
  path, start_line: line, end_line: line,
})) };

const pg = await startPg();
try {
  const { db } = pg.handle;
  const local = await seed(db);
  const [repo] = await db.update(repos).set({ fullName: '3anpaln/dev-digest', name: 'dev-digest', clonePath: '/fixture/dev-digest' })
    .where(eq(repos.workspaceId, local.workspaceId)).returning();
  if (!repo) throw new Error('Seed repository unavailable');
  const git = new MockGitClient({ head: commit, files: { [path]: body } });
  const provider = new MockLLMProvider('openai', { structuredBySchema: { repository_conventions: { findings: [proposal] } } });
  const app = await buildApp({ config: loadConfig({ NODE_ENV: 'test' }), db, overrides: {
    git, llm: { openai: provider }, auth: {
      async currentUser() { return { id: local.userId, email: 'local@example.invalid', name: 'Local reviewer' }; },
      async currentWorkspace() { return { id: local.workspaceId, name: 'Experiment' }; },
    },
  } });
  const base = '/repos/' + repo.id + '/conventions';
  const query = '?branch=' + encodeURIComponent(branch);
  try {
    const started = await app.inject({ method: 'POST', url: base + '/scan', payload: { branch, directory } });
    if (started.statusCode !== 202 || started.json().commit !== commit) throw new Error('Pinned scan did not start');
    await app.container.jobs.onIdle();
    const page = (await app.inject({ url: base + query })).json();
    const finding = page.findings?.find((item: { rule: string }) => item.rule === rule);
    if (!finding || page.successful?.commit !== commit) throw new Error('Pinned scan did not produce the expected rule');
    const accepted = await app.inject({ method: 'PATCH', url: base + '/findings/' + finding.id + query,
      payload: { revision: finding.revision, decision: 'accepted', scope: path } });
    if (accepted.statusCode !== 200) throw new Error('Rule was not accepted');
    const draft = (await app.inject({ url: base + '/skill-draft' + query })).json();
    const requestId = randomUUID();
    const saved = await app.inject({ method: 'POST', url: base + '/skills' + query, payload: {
      requestId, revision: draft.revision, name: draft.name, description: draft.description, body: draft.body,
    } });
    if (saved.statusCode !== 201) throw new Error('Skill was not saved');
    const versions = (await app.inject({ url: '/skills/' + requestId + '/versions' })).json();
    if (versions[0]?.version !== 1 || versions[0].body !== draft.body) throw new Error('Saved body did not match the draft');
    await writeFile(destination, versions[0].body);
    console.log('Exported Studio skill v1 from scan ' + commit);
  } finally {
    await app.close();
  }
} finally {
  await pg.stop();
}

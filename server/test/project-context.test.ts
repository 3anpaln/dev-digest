import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SimpleGitClient } from '../src/adapters/git/simple-git.js';
import { ProjectContextTokenizer } from '../src/adapters/tokenizer/project-context.js';
import { ProjectContextModelBudgets } from '../src/modules/project-context/model-budget.js';
import { CATALOG_LIMIT, DocumentPolicy, DOCUMENT_LIMIT, validDocumentPath } from '../src/modules/project-context/policy.js';
import { projectContextProcessingBudget } from '../src/modules/project-context/service.js';

describe('Project Context repository policy', () => {
  it('bounds lookup count and prompt framing before reading documents', () => {
    const paths = Array.from({ length: 5_001 }, (_, i) => `docs/${i}.md`);
    expect(() => projectContextProcessingBudget(paths)).toThrow('up to 5,000 attachments');
    const longLabels = paths.slice(0, 1_000).map((path) => `docs/${'"'.repeat(3_000)}/${path}`);
    expect(() => projectContextProcessingBudget(longLabels)).toThrow('16 MiB');
  });
  it('discovers nested, dot-directory, and overlapping roots in stable capped order', () => {
    const policy = new DocumentPolicy();
    const generated = Array.from({ length: CATALOG_LIMIT }, (_, i) => `docs/${`${i}`.padStart(4, '0')}.md`);
    const paths = ['unrelated/readme.md', 'docs/a.txt', '.devdigest/specs/a.md', 'src/docs/specs/a.md', ...generated, generated[0]!];
    const result = policy.discover('owner/repo', paths);
    expect(result).toEqual(policy.discover('owner/repo', [...paths].reverse()));
    expect(result.capped).toBe(true);
    expect(result.documents).toHaveLength(CATALOG_LIMIT);
    expect(result.documents[0]).toEqual({ path: '.devdigest/specs/a.md', type: 'Specs' });
    expect(result.documents.at(-1)?.path).toBe('docs/4998.md');
    expect(policy.discover('owner/repo', generated).capped).toBe(true);
    expect(policy.discover('owner/repo', generated.slice(1)).capped).toBe(false);
  });

  it('replaces default roots per project and rejects paths with ambiguous traversal', () => {
    const policy = new DocumentPolicy({ 'owner/repo': [{ pattern: '**/{handbook,guides}/**/*.md', type: 'Handbook' }] });
    expect(policy.discover('Owner/Repo', ['docs/a.md', '.devdigest/guides/edit.md', 'handbook/.hidden/a.md']).documents)
      .toEqual([
        { path: '.devdigest/guides/edit.md', type: 'Handbook' },
        { path: 'handbook/.hidden/a.md', type: 'Handbook' },
      ]);
    expect(policy.typeOf('owner/another', 'docs/a.md')).toBe('Docs');
    for (const path of ['/docs/a.md', 'C:/docs/a.md', 'docs\\a.md', 'docs/../a.md', 'docs/./a.md', 'docs//a.md', 'docs/a\nxxx.md']) {
      expect(validDocumentPath(path)).toBe(false);
    }
  });

  it('reads regular bounded UTF-8 files from immutable Git objects', async () => {
    const root = await mkdtemp(join(tmpdir(), 'devdigest-project-context-'));
    const project = { owner: 'owner', name: 'repo' };
    const cloned = join(root, project.owner, project.name);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: cloned, encoding: 'utf8' });
    const adapter = new SimpleGitClient(root);
    // The temporary repository belongs to this process. Avoid inherited Git
    // config entries for other worktrees that simple-git may strip individually.
    vi.stubEnv('GIT_CONFIG_COUNT', undefined);
    try {
      await mkdir(join(cloned, 'docs'), { recursive: true });
      await mkdir(join(cloned, 'docs', 'directory.md'));
      git('init', '-q');
      git('config', 'core.autocrlf', 'false');
      git('config', 'user.name', 'DevDigest Tests');
      git('config', 'user.email', 'tests@example.com');
      const content = '\ufeff# Base\r\n\r\nExact Markdown 📝\r\n';
      await writeFile(join(cloned, 'docs', 'guide.md'), content);
      await writeFile(join(cloned, 'docs', 'invalid.md'), Buffer.from([0xff]));
      await writeFile(join(cloned, 'docs', 'large.md'), Buffer.alloc(DOCUMENT_LIMIT + 1, 'a'));
      await writeFile(join(cloned, 'docs', 'directory.md', 'file.txt'), 'directory marker');
      git('add', '.');
      const target = git('hash-object', '-w', 'docs/guide.md').trim();
      git('update-index', '--add', '--cacheinfo', `120000,${target},docs/link.md`);
      git('commit', '-qm', 'Base');
      const base = git('rev-parse', 'HEAD').trim();
      await writeFile(join(cloned, 'docs', 'guide.md'), '# Head');
      git('commit', '-qam', 'Head');
      const head = git('rev-parse', 'HEAD').trim();
      git('update-ref', 'refs/remotes/origin/main', head);

      expect(await adapter.branchHead(project, 'main')).toBe(head);
      const tourSignal = new AbortController().signal;
      expect(await adapter.listTourPaths(project, base, tourSignal)).not.toContain('docs/link.md');
      expect(await adapter.readTourFile(project, base, 'docs/guide.md', DOCUMENT_LIMIT)).toEqual({ status: 'found', content });
      expect(await adapter.readTourFile(project, base, 'docs/invalid.md', DOCUMENT_LIMIT)).toEqual({ status: 'unreadable' });
      expect(await adapter.listTrackedSourcePaths(project, base)).not.toContain('docs/link.md');
      expect(await adapter.readProjectDocumentAt(project, base, 'docs/guide.md', DOCUMENT_LIMIT)).toEqual({ status: 'found', content });
      expect(await adapter.readProjectDocumentAt(project, head, 'docs/guide.md', DOCUMENT_LIMIT)).toEqual({ status: 'found', content: '# Head' });
      expect(await adapter.readProjectDocumentAt(project, base, 'docs/invalid.md', DOCUMENT_LIMIT)).toEqual({ status: 'unreadable' });
      expect(await adapter.readProjectDocumentAt(project, base, 'docs/large.md', DOCUMENT_LIMIT)).toEqual({ status: 'too_large', bytes: DOCUMENT_LIMIT + 1 });
      expect(await adapter.readProjectDocumentAt(project, base, 'docs/link.md', DOCUMENT_LIMIT)).toEqual({ status: 'non_file' });
      expect(await adapter.readProjectDocumentAt(project, base, 'docs/directory.md', DOCUMENT_LIMIT)).toEqual({ status: 'non_file' });
      expect(await adapter.readProjectDocumentAt(project, base, 'docs/absent.md', DOCUMENT_LIMIT)).toEqual({ status: 'missing' });
      await expect(adapter.readProjectDocumentAt(project, 'b'.repeat(40), 'docs/guide.md', DOCUMENT_LIMIT)).rejects.toThrow();
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('Project Context model budgets', () => {
  it('bounds tokenizer work for long pre-tokenized input while counting ordinary prose exactly', () => {
    const tokenizer = new ProjectContextTokenizer();
    const extreme = 'a'.repeat(DOCUMENT_LIMIT);
    expect(tokenizer.count('gpt-4o', extreme)).toEqual({ tokens: DOCUMENT_LIMIT, estimated: true });
    const ordinary = '# Source heading with a long line of text.\n'.repeat(2500);
    expect(tokenizer.count('gpt-4o', ordinary)).toEqual({ tokens: 25_000, estimated: false });
  });

  it('uses context window and output reserve, clips separate input limits, and caches provider metadata', async () => {
    const list = vi.fn(async () => [
      { id: 'small', contextLength: 32_000, maxOutputTokens: 2_000, inputLimit: 20_000 },
      { id: 'large', contextLength: 128_000 },
    ]);
    const budgets = new ProjectContextModelBudgets(list, () => undefined);
    expect(await budgets.limits('openrouter', 'small')).toEqual({ inputLimit: 20_000, advisoryThreshold: 2_000, outputTokens: 2_000 });
    expect(await budgets.limits('openrouter', 'large')).toEqual({ inputLimit: 123_904, advisoryThreshold: 8_000, outputTokens: 4_096 });
    expect(await budgets.limits('openrouter', 'missing')).toEqual({ inputLimit: null, advisoryThreshold: null, outputTokens: 4_096 });
    expect(list).toHaveBeenCalledTimes(1);
  });
});

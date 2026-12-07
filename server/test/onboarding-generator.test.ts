import { describe, expect, it, vi } from 'vitest';
import { createTourGenerator } from '../src/modules/onboarding/generator.js';
import { collectEvidence, promptEvidence } from '../src/modules/onboarding/evidence.js';
import type { OnboardingJob } from '../src/modules/onboarding/attempt.js';
import { INDEXER_VERSION } from '../src/modules/repo-intel/constants.js';

const job: OnboardingJob = {
  id: 'job', workspaceId: 'workspace', repoId: 'repo', branch: 'main', revision: 'a'.repeat(40),
  indexedFiles: 4, partial: true, model: { provider: 'openrouter', model: 'example' },
};
const proposal = {
  section_order: ['architecture', 'critical_paths', 'setup', 'reading_path', 'first_tasks'],
  architecture: { overview: 'The entry module starts the service.', files: ['f2'] },
  critical_paths: [{ title: 'Startup', description: 'Service entry', files: ['f2', 'f999'] }],
  setup: [
    { command: 'c1', description: 'Create the configuration file' },
    { command: 'c2', description: 'Start locally' },
    { command: 'c999', description: 'Invented' },
  ],
  reading_path: [{ file: 'f1', description: 'Find startup instructions' }, { file: 'f1', description: 'Duplicate' }],
  first_tasks: [{ title: 'Expand the guide', action: 'Document startup', completion: 'A new step is in the guide', files: ['f1'] }],
};

function fixture() {
  const sources: Record<string, string> = {
    'README.md': '# Service\n```bash\ncp .env.example .env\npnpm dev --filter "web app"\n```\n',
    'src/main.ts': "import { start } from './engine.js';\nstart();",
    'src/engine.ts': 'export function start() {}',
    'src/private.ts': 'const password = "literal-value";',
    '.env.local': 'SOME_KEY=do-not-send',
  };
  const readTourFile = vi.fn(async (_repo: unknown, _revision: string, path: string, _limit: number) => (
    { status: 'found', content: sources[path] }
  ));
  const completeStructured = vi.fn().mockResolvedValue({ data: proposal, raw: JSON.stringify(proposal) });
  const llm = vi.fn().mockResolvedValue({ completeStructured });
  const getTourSnapshot = vi.fn().mockResolvedValue({
    state: {
      repoId: job.repoId, status: 'partial', lastIndexedSha: job.revision, indexerVersion: INDEXER_VERSION,
      filesIndexed: 4, filesSkipped: 1, durationMs: 10, updatedAt: new Date(),
    },
    paths: ['src/main.ts', 'src/engine.ts', 'src/private.ts', '.env.local'],
    edges: [{ fromFile: 'src/main.ts', toFile: 'src/engine.ts' }, { fromFile: 'src/engine.ts', toFile: 'src/main.ts' }],
  });
  const generate = createTourGenerator({
    project: async () => ({ owner: 'example', name: 'test', branch: 'main' }),
    index: { getTourSnapshot },
    git: { listTourPaths: async () => Object.keys(sources), readTourFile },
    llm,
    runtimeImports: (path) => path === 'src/main.ts' ? ['./engine.js'] : [],
  });
  return { generate, getTourSnapshot, llm, completeStructured, readTourFile };
}

describe('onboarding evidence and structured output', () => {
  it('bounds source reads and serialized excerpts even when text requires JSON escaping', async () => {
    const paths = Array.from({ length: 40 }, (_, i) => `src/module-${i}.ts`);
    const source = '\\"😀\n'.repeat(2_000);
    const readTourFile = vi.fn(async (_repo: unknown, _revision: string, _path: string, limit: number) => {
      const bytes = Buffer.from(source);
      return { status: 'found', content: bytes.subarray(0, limit - limit % 7).toString() };
    });
    const evidence = await collectEvidence(
      { listTourPaths: async () => paths, readTourFile }, { owner: 'example', name: 'test' }, job.revision,
      { state: { repoId: job.repoId, status: 'full', lastIndexedSha: job.revision, indexerVersion: INDEXER_VERSION,
        filesIndexed: 40, filesSkipped: 0, durationMs: 1, updatedAt: new Date() }, paths, edges: [] },
      new AbortController().signal, () => [],
    );
    expect(readTourFile.mock.calls.length).toBeLessThanOrEqual(24);
    expect(evidence.files.reduce((total, file) => total + Buffer.byteLength(file.source), 0)).toBeLessThanOrEqual(128 * 1024);
    const prompt = promptEvidence(evidence);
    expect(prompt.files.length).toBeGreaterThan(1);
    expect(Buffer.byteLength(JSON.stringify(prompt.files))).toBeLessThanOrEqual(16 * 1024);
  });

  it('pins reads, hides credentials, and resolves only evidence-backed IDs', async () => {
    const { generate, getTourSnapshot, llm, completeStructured, readTourFile } = fixture();
    const tour = await generate(job, new AbortController().signal);
    expect(getTourSnapshot).toHaveBeenCalledWith(job.repoId, job.revision);
    expect(llm).toHaveBeenCalledWith('openrouter');
    expect(completeStructured.mock.calls[0]?.[0]).toMatchObject({ model: job.model.model, maxTokens: 4096, maxRetries: 0 });
    const prompt = JSON.stringify(completeStructured.mock.calls[0]?.[0].messages);
    expect(prompt).not.toMatch(/literal-value|private\.ts|\.env\.local|do-not-send/);
    expect(readTourFile.mock.calls.every(([, revision, path, limit]) =>
      revision === job.revision && path !== '.env.local' && limit <= 16 * 1024)).toBe(true);
    expect(tour.sections.setup.map(({ command }) => command)).toEqual(['cp .env.example .env', 'pnpm dev --filter "web app"']);
    expect(tour.sections.critical_paths[0]?.files).toEqual([{ label: 'src/main.ts', path: 'src/main.ts' }]);
    expect(tour.sections.reading_path).toHaveLength(1);
    expect(tour.sections.first_tasks[0]?.completion).toBe('A new step is in the guide');
    expect(tour.sections.architecture.diagram?.split('\n')).toEqual([
      'flowchart LR', '  f2["src/main.ts"] --> f3["src/engine.ts"]',
    ]);
  });

  it('skips provider dispatch when the pinned index is no longer readable', async () => {
    const { generate, getTourSnapshot, llm, readTourFile } = fixture();
    getTourSnapshot.mockResolvedValue(null);
    await expect(generate(job, new AbortController().signal)).rejects.toThrow('pinned repository index');
    expect(llm).not.toHaveBeenCalled();
    expect(readTourFile).not.toHaveBeenCalled();
  });

  it('rejects a duplicate or out-of-order section', async () => {
    const { generate, completeStructured } = fixture();
    completeStructured.mockResolvedValue({
      raw: '{}', data: { ...proposal, section_order: ['setup', 'architecture', 'setup', 'reading_path', 'first_tasks'] },
    });
    await expect(generate(job, new AbortController().signal)).rejects.toThrow('section order');
  });
});

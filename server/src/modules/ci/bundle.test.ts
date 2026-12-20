import { describe, expect, it } from 'vitest';
import { buildCiFiles, validateWorkflow } from './bundle.js';
import { zipFiles, zipTextEntries } from './zip.js';

const config = (provider = 'openrouter') => ({
  repo: 'acme/payments-api', base: 'main',
  agent: { id: '8e03cd55-4a16-4a7b-a31e-d41bc830e175', name: 'Security Reviewer', provider, model: 'model-x', systemPrompt: 'Review code', strategy: 'single-pass', ciFailOn: 'critical' },
  skills: [{ name: 'secret-check', body: 'Check secrets.' }],
  triggers: ['opened', 'synchronize'], postAs: 'github_review' as const,
});

describe('CI export bundle', () => {
  it('exports the manifest, selected skills, empty memory, complete runner output, and workflow', async () => {
    const files = await buildCiFiles(config());
    expect(files.find((file) => file.path.endsWith('/security-reviewer.yaml'))?.contents).toContain('secret-check');
    expect(files.find((file) => file.path === '.devdigest/skills/secret-check.md')?.contents).toBe('Check secrets.');
    expect(files.find((file) => file.path === '.devdigest/memory.jsonl')?.contents).toBe('');
    expect(files.some((file) => file.path === '.devdigest/runner/index.js')).toBe(true);
    expect(files.some((file) => file.path.endsWith('.devdigest/runner/300.index.js'))).toBe(true);
    expect(files.find((file) => file.path === '.github/workflows/devdigest-review.yml')?.contents).toContain('pull_request_target');
    expect(files.find((file) => file.path === '.github/workflows/devdigest-review.yml')?.contents).toContain('Verify bundled runner');
    const workflow = files.find((file) => file.path === '.github/workflows/devdigest-review.yml')!.contents;
    expect(workflow).toContain('AUTHORIZATION: basic $GIT_AUTH');
    expect(workflow).toContain("printf '::add-mask::%s\\n'");
  });

  it.each(['openrouter', 'openai', 'anthropic'])('validates the trusted workflow for %s', async (provider) => {
    const files = await buildCiFiles(config(provider));
    const workflow = files.find((file) => file.path === '.github/workflows/devdigest-review.yml')!.contents;
    expect(validateWorkflow(workflow, 'main', ['opened', 'synchronize'], provider)).toBeNull();
    expect(validateWorkflow(workflow.replace('node .devdigest/runner/index.js', 'echo unsafe\n        run: node .devdigest/runner/index.js'), 'main', ['opened', 'synchronize'], provider)).not.toBeNull();
    expect(validateWorkflow(workflow.replace('Verify bundled runner', 'Skip runner verification'), 'main', ['opened', 'synchronize'], provider)).not.toBeNull();
  });

  it('rejects marketplace actions and unrelated workflow triggers', async () => {
    const files = await buildCiFiles(config());
    const workflow = files.find((file) => file.path === '.github/workflows/devdigest-review.yml')!.contents;
    expect(validateWorkflow(workflow.replace('pull_request_target:', 'push:\n    branches: [main]\n  pull_request_target:'), 'main', ['opened', 'synchronize'], 'openrouter')).not.toBeNull();
    expect(validateWorkflow(workflow.replace('run: node .devdigest/runner/index.js', 'uses: vendor/action@v1'), 'main', ['opened', 'synchronize'], 'openrouter')).not.toBeNull();
  });

  it('writes readable ZIP entries with repository-relative names', () => {
    const archive = zipFiles([{ path: '.devdigest/memory.jsonl', contents: '' }, { path: 'sample.txt', contents: 'hello' }]);
    expect(zipTextEntries(archive)).toEqual(['hello']);
    expect(archive.readUInt32LE(0)).toBe(0x04034b50);
  });
});

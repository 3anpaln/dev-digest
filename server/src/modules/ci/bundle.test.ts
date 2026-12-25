import { fileURLToPath } from 'node:url';
import { AgentManifest } from '@devdigest/shared';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { buildCiFiles, validateWorkflow } from './bundle.js';
import { zipFiles, zipTextEntries } from './zip.js';

const runnerRoot = fileURLToPath(new URL('../../../../.devdigest/runner/', import.meta.url));
const config = () => ({
  repo: 'acme/payments-api', base: 'main',
  agent: { id: '8e03cd55-4a16-4a7b-a31e-d41bc830e175', name: 'Security Reviewer', model: 'openai/gpt-4.1', systemPrompt: 'Review code', strategy: 'single-pass', ciFailOn: 'critical' },
  skills: [{ name: 'secret-check', body: 'Check secrets.' }],
  triggers: ['opened', 'synchronize'], postAs: 'github_review' as const,
});

describe('CI export bundle', () => {
  it('exports the manifest, selected skills, empty memory, complete runner output, and workflow', async () => {
    const files = await buildCiFiles(config(), runnerRoot);
    const manifest = files.find((file) => file.path.endsWith('/security-reviewer.yaml'))!;
    expect(AgentManifest.parse(parse(manifest.contents))).toEqual({
      agent_id: config().agent.id, name: 'Security Reviewer', provider: 'openrouter', model: 'openai/gpt-4.1',
      system_prompt: 'Review code', skills: ['secret-check'], strategy: 'single-pass', ci_fail_on: 'critical',
    });
    expect(files.find((file) => file.path === '.devdigest/skills/secret-check.md')?.contents).toBe('Check secrets.');
    expect(files.find((file) => file.path === '.devdigest/memory.jsonl')?.contents).toBe('');
    expect(files.some((file) => file.path === '.devdigest/runner/index.js')).toBe(true);
    expect(files.some((file) => file.path.endsWith('.devdigest/runner/300.index.js'))).toBe(true);
    expect(files.find((file) => file.path === '.github/workflows/devdigest-review.yml')?.contents).toContain('pull_request:');
    expect(files.find((file) => file.path === '.github/workflows/devdigest-review.yml')?.contents).toContain('Verify bundled runner');
    const workflow = files.find((file) => file.path === '.github/workflows/devdigest-review.yml')!.contents;
    expect(workflow).toContain('OPENROUTER_API_KEY');
    expect(workflow).not.toContain('OPENAI_API_KEY');
    expect(workflow).toContain('AUTHORIZATION: basic $GIT_AUTH');
    expect(workflow).toContain("printf '::add-mask::%s\\n'");
  });

  it('validates the trusted workflow and rejects a stale runner checksum', async () => {
    const files = await buildCiFiles(config(), runnerRoot);
    const workflow = files.find((file) => file.path === '.github/workflows/devdigest-review.yml')!.contents;
    const triggers = ['opened', 'synchronize'];
    const validation = { generatedWorkflow: workflow };
    expect(validateWorkflow(workflow, 'main', triggers, validation)).toBeNull();
    const stale = workflow.replace(/EXPECTED_RUNNER_SHA256: '[a-f0-9]{64}'/, "EXPECTED_RUNNER_SHA256: '" + '0'.repeat(64) + "'");
    expect(validateWorkflow(stale, 'main', triggers, validation)).toMatch(/regenerate/i);
    expect(validateWorkflow(workflow.replace('node .devdigest/runner/index.js', 'echo unsafe\n        run: node .devdigest/runner/index.js'), 'main', triggers)).not.toBeNull();
    expect(validateWorkflow(workflow.replace('Verify bundled runner', 'Skip runner verification'), 'main', triggers)).not.toBeNull();
  });

  it('rejects marketplace actions and unrelated workflow triggers', async () => {
    const files = await buildCiFiles(config(), runnerRoot);
    const workflow = files.find((file) => file.path === '.github/workflows/devdigest-review.yml')!.contents;
    expect(validateWorkflow(workflow.replace('pull_request:', 'push:\n    branches: [main]\n  pull_request:'), 'main', ['opened', 'synchronize'])).not.toBeNull();
    expect(validateWorkflow(workflow.replace('pull_request:', 'pull_request_target:'), 'main', ['opened', 'synchronize'])).not.toBeNull();
    expect(validateWorkflow(workflow.replace('run: node .devdigest/runner/index.js', 'uses: vendor/action@v1'), 'main', ['opened', 'synchronize'])).not.toBeNull();
  });

  it('requires the complete job condition for current exports', async () => {
    const files = await buildCiFiles(config(), runnerRoot);
    const workflow = files.find((file) => file.path === '.github/workflows/devdigest-review.yml')!.contents;
    for (const value of ['', '    if: null\n', '    if: false\n', "    if: ''\n"]) {
      expect(validateWorkflow(workflow.replace(/^    if: .*\n/m, value), 'main', config().triggers)).toMatch(/scoped/);
    }
    const missingExclusion = workflow.replace(" && github.event.pull_request.head.ref != 'devdigest/ci'", '');
    expect(validateWorkflow(missingExclusion, 'main', config().triggers)).toMatch(/scoped/);
  });

  it('writes readable ZIP entries with repository-relative names', () => {
    const archive = zipFiles([{ path: '.devdigest/memory.jsonl', contents: '' }, { path: 'sample.txt', contents: 'hello' }]);
    expect(zipTextEntries(archive)).toEqual(['hello']);
    expect(archive.readUInt32LE(0)).toBe(0x04034b50);
  });
});

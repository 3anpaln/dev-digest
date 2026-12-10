import { OpenRouterProvider } from '@devdigest/reviewer-core';
import type { BlastRadiusResponse, FeatureModelChoice } from '@devdigest/shared';
import { describe, expect, it, vi } from 'vitest';
import { AnthropicProvider } from '../src/adapters/llm/anthropic.js';
import { OpenAIProvider } from '../src/adapters/llm/openai.js';
import { briefGenerator } from '../src/modules/brief/generate.js';
import type { Attachment, BriefEvidence, BriefSnapshot } from '../src/modules/brief/ports.js';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const indexed = 'c'.repeat(40);
const suggested = {
  summary: 'Add a new entry point for customers. The motivation is unknown.',
  risks: [
    { kind: 'behavior', severity: 'medium', title: 'Callers', explanation: 'Check call sites.', file_refs: ['src/core.ts', 'src/caller.ts', 'invented.ts'] },
    { kind: 'behavior', severity: 'low', title: 'Unsupported', explanation: 'Check invented file.', file_refs: ['invented.ts'] },
  ],
  review_focus: [
    { file: 'src/old.ts', line: 7, reason: 'Check the removed entry point.' },
    { file: 'src/core.ts', line: 21, reason: 'Check the new entry point.' },
    { file: 'src/core.ts', line: 999, reason: 'Invented line.' },
    { file: 'src/caller.ts', line: 2, reason: 'Caller-only file.' },
  ],
};
const snapshot: BriefSnapshot = {
  pull: {
    id: 'pr', repoId: 'repo', base: 'main', baseSha: base, headSha: head,
    title: 'Add an entry point',
    body: 'Keep this prose.\n--- a/main.ts\n+++ b/main.ts\n@@ -1 +1 @@\n-old\n+BODY_SENTINEL\nPreserve this too.\n' +
      '"😀\\'.repeat(2_500),
    filesCount: 123, additions: 500, deletions: 10,
  },
  repo: { owner: 'acme', name: 'service' },
  complete: true,
  verified: true,
  files: [
    ...Array.from({ length: 120 }, (_, i) => ({
      path: 'dist/' + '😀'.repeat(45) + i + '.js', additions: 2, deletions: 1, status: 'modified', patch: null, blob: null,
    })),
    { path: 'src/core.ts', additions: 1, deletions: 0, status: 'renamed', patch: '@@ -20 +20,2 @@\n old\n+PATCH_SENTINEL',
      blob: { owner: 'fork-owner', repo: 'fork', revision: head } },
    { path: 'src/index.ts', additions: 1, deletions: 0, status: 'modified', patch: '@@ -0,0 +1 @@\n+new', blob: null },
    { path: 'src/old.ts', additions: 0, deletions: 1, status: 'removed', patch: '@@ -7 +0,0 @@\n-deleted', blob: null },
  ],
};

const blast: BlastRadiusResponse = {
  changed_symbols: [{ name: 'core', file: 'src/core.ts', kind: 'function' }],
  downstream: [{
    symbol: 'core', symbol_file: 'src/core.ts', callers: [{ name: 'call', file: 'src/caller.ts', line: 2 }],
    endpoints_affected: [], crons_affected: [],
  }],
  summary: 'One caller',
  counts: { symbols: 1, callers: 1, endpoints: 0, crons: 0 },
  indexed_sha: indexed, index_status: 'partial', degraded: true, reason: 'index_partial', pr_files_complete: true,
};

function evidence(): BriefEvidence {
  const agent = (n: number) => ({ id: '00000000-0000-4000-8000-00000000000' + n, name: 'Reviewer ' + n });
  async function* documents(): AsyncGenerator<Attachment> {
    yield {
      path: 'docs/a.md', type: 'Docs', agents: [agent(1), agent(2)],
      content: 'Before.\n~~~diff\n+DOC_SENTINEL\n~~~\nAfter.',
    };
    yield { path: 'docs/b.md', type: 'Docs', content: 'Second document. ' + 'é😀'.repeat(3_000), agents: [agent(2)] };
    yield { path: 'docs/c.md', type: 'Docs', content: 'Budget omitted', agents: [agent(3)] };
  }
  return { intent: null, blast, attachments: documents() };
}

describe.each(['openai', 'anthropic', 'openrouter'] as const)('PR brief through %s transport', (provider) => {
  it.each(['success', 'invalid', 'retryable', 'too-large'] as const)('controls bytes, grounding and attempts for %s', async (scenario) => {
    const transport = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (scenario === 'retryable') return Response.json({ error: { message: 'busy' } }, { status: 503 });
      const data = scenario === 'invalid' ? { summary: '' } : suggested;
      return Response.json(provider === 'anthropic'
        ? { content: [{ type: 'tool_use', input: data }], usage: { input_tokens: 20, output_tokens: 10 } }
        : { choices: [{ message: { content: JSON.stringify(data) }, finish_reason: 'stop' }] });
    });
    const llm = provider === 'anthropic' ? new AnthropicProvider('test', transport) :
      provider === 'openai' ? new OpenAIProvider('test', transport) :
        new OpenRouterProvider('test', { fetch: transport });
    const model = scenario === 'too-large' ? 'm'.repeat(34 * 1024) : 'configured/model';
    const modelChoice: FeatureModelChoice = { provider, model };
    const report = vi.fn();
    const run = briefGenerator({
      evidence: async () => evidence(),
      model: async () => modelChoice,
      provider: async () => llm,
      capacity: async () => ({ outputTokens: 3_072, inputLimit: null }),
      tokens: () => 0,
    })({ workspaceId: 'workspace', prId: 'pr' }, snapshot, report);

    if (scenario === 'too-large') {
      await expect(run).rejects.toMatchObject({ code: 'input_limit' });
      expect(transport).not.toHaveBeenCalled();
      expect(report).toHaveBeenCalledWith(expect.objectContaining({ attempts: 0, outcome: 'input_limit' }));
      return;
    }

    if (scenario === 'success') {
      const brief = await run;
      expect(brief.risks.risks.map(({ file_refs }) => file_refs)).toEqual([['src/core.ts', 'src/caller.ts']]);
      expect(brief.review_focus.map(({ side, line }) => [side, line])).toEqual([['LEFT', 7], ['RIGHT', 21]]);
      expect(brief.risk_targets).toEqual([
        { file: 'src/core.ts', owner: 'fork-owner', repo: 'fork', revision: head },
        { file: 'src/caller.ts', owner: 'acme', repo: 'service', revision: indexed },
      ]);
      expect(brief.evidence).toMatchObject({ intent: 'missing', blast: 'partial', files: 'partial', attachments: 'partial' });
      expect(brief.attribution.map(({ type, agents }) => [type, agents.map(({ name }) => name)]))
        .toEqual([['Docs', ['Reviewer 1', 'Reviewer 2']]]);
    } else {
      await expect(run).rejects.toBeInstanceOf(Error);
    }

    expect(transport).toHaveBeenCalledOnce();
    const body = transport.mock.calls[0]?.[1]?.body as string;
    const sent = JSON.parse(body);
    const messages = provider === 'anthropic' ? [{ role: 'system', content: sent.system }, ...sent.messages] : sent.messages;
    expect(sent.model).toBe(model);
    expect(Buffer.byteLength(JSON.stringify(messages))).toBeLessThanOrEqual(24 * 1024);
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(32 * 1024);
    expect(body).not.toMatch(/SENTINEL|@@ -|Budget omitted/);
    expect(body).toContain('Preserve this too.');
    expect(body).toContain('Before.');
    expect(body).toContain('After.');
    const input = JSON.parse(messages[1].content);
    expect(input.diff.counts).toMatchObject({ files: 123, additions: 500, deletions: 10 });
    expect(input.diff.files.slice(0, 2).map(({ file }: { file: string }) => file)).toEqual(['src/core.ts', 'src/old.ts']);
    expect(input.documents.map(({ path }: { path: string }) => path)).toEqual(['docs/a.md', 'docs/b.md']);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({
      model, attempts: 1, inputBytes: Buffer.byteLength(body), outcome: scenario === 'success' ? 'validated' : 'failed',
    }));
    expect(JSON.stringify(report.mock.calls)).not.toContain('Keep this prose');
  });
});

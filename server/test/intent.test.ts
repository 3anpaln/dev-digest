import { describe, expect, it, vi } from 'vitest';
import { MockGitClient, MockGitHubClient, MockLLMProvider } from '../src/adapters/mocks.js';
import { parseUnifiedDiff } from '../src/adapters/git/diff-parser.js';
import type { Container } from '../src/platform/container.js';
import { collectIntentEvidence } from '../src/modules/pulls/intent-sources.js';
import { IntentService } from '../src/modules/pulls/intent.js';
import type { PullRow, ReviewRepository } from '../src/modules/reviews/repository.js';
import { isPublicAddress } from '../src/modules/pulls/intent-document.js';

describe('PR intent evidence', () => {
  it('reads a ticket and plan while exposing only file and hunk metadata', async () => {
    const repo = { owner: 'acme', name: 'payments' };
    const github = new MockGitHubClient();
    const issue = vi.spyOn(github, 'getIssue');
    const git = new MockGitClient({ files: { 'docs/plan.md': 'Throttle public endpoints to 100 requests per minute.' } });
    const container = { github: async () => github, git } as unknown as Container;
    const readDocument = vi.fn(async () => null);
    const diff = parseUnifiedDiff([
      'diff --git a/api.ts b/api.ts',
      '--- a/api.ts',
      '+++ b/api.ts',
      '@@ -1 +1,2 @@ function api()',
      ' oldContext',
      '+privateLine',
    ].join('\n'));
    const evidence = await collectIntentEvidence(container, repo, {
      title: 'Throttle public endpoints',
      body: 'Closes #471. [Plan](docs/plan.md) [Spec](https://example.com/spec?token=secret)',
      headSha: 'a'.repeat(40),
    }, diff.files, readDocument);

    expect(issue).toHaveBeenCalledTimes(1);
    expect(issue).toHaveBeenCalledWith(repo, 471);
    expect(evidence).toContainEqual({
      source: { kind: 'ticket', reference: '#471', status: 'used' },
      text: 'Issue #471\nmock issue',
    });
    expect(evidence).toContainEqual({
      source: { kind: 'document', reference: 'docs/plan.md', status: 'used' },
      text: 'Throttle public endpoints to 100 requests per minute.',
    });
    expect(evidence).toContainEqual({
      source: { kind: 'document', reference: 'example.com/spec', status: 'unavailable' },
    });
    const changes = evidence.find(({ source }) => source.kind === 'changes')?.text;
    expect(JSON.parse(changes!)).toEqual([{ path: 'api.ts', headers: ['@@ -1 +1,2 @@ function api()'] }]);
    expect(JSON.stringify(evidence)).not.toContain('privateLine');
    expect(JSON.stringify(evidence)).not.toContain('oldContext');
  });

  it('classifies thin PRs once per in-flight revision and logs only prompt metadata', async () => {
    const llm = new MockLLMProvider('openrouter', {
      structured: { summary: 'Throttle public traffic', in_scope: ['Public endpoints'], out_of_scope: [] },
    });
    const writes = vi.fn<ReviewRepository['upsertIntent']>().mockResolvedValue(true);
    const getIntent = vi.fn<ReviewRepository['getIntent']>();
    const container = {
      db: { select: () => ({ from: () => ({ where: async () => [] }) }) },
      llm: async () => llm,
      reviewRepo: { getPrFiles: async () => [], getIntent, upsertIntent: writes },
    } as unknown as Container;
    const service = new IntentService(container);
    const pull = { id: 'pr', workspaceId: 'ws', headSha: 'abc', baseSha: 'base-1', base: 'main', title: 'Private title', body: '' } as PullRow;
    const repo = { owner: 'acme', name: 'payments' } as Parameters<IntentService['resolve']>[1];
    const diff = await new MockGitClient().diff();
    const report = vi.fn();

    const [a, b] = await Promise.all([
      service.resolve(pull, repo, diff, report),
      service.resolve(pull, repo, diff, report),
    ]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({
      summary: 'Throttle public traffic', confidence: 'low', stale: false,
      sources: expect.arrayContaining([{ kind: 'description', status: 'unavailable' }]),
    });
    expect(writes).toHaveBeenCalledTimes(1);
    const call = llm.calls.find(({ method }) => method === 'completeStructured');
    expect(call?.req).toMatchObject({ schemaName: 'Intent' });
    expect(JSON.stringify(call)).toContain('Private title');
    expect(JSON.stringify(call)).not.toContain('sk_live_xxx');
    expect(JSON.stringify(report.mock.calls)).toContain('estimatedTokensIn');
    expect(JSON.stringify(report.mock.calls)).not.toContain('Private title');
    const [, classified, evidence] = writes.mock.calls[0]!;
    getIntent.mockResolvedValue({
      prId: pull.id, intent: classified.summary, inScope: classified.in_scope, outOfScope: classified.out_of_scope, evidence,
    });
    expect(await service.readSaved(pull)).toMatchObject({ stale: false });
    expect(await service.readSaved({ ...pull, baseSha: 'base-2' })).toMatchObject({ stale: true });
  });

  it('requires public routable addresses for outbound documents', () => {
    for (const address of ['127.0.0.1', '10.0.0.1', '100.64.0.1', '169.254.169.254', '198.18.0.1',
      '::1', '::ffff:127.0.0.1', '64:ff9b::1', 'fc00::1', 'fe80::1', '2001:db8::1', '2002::1']) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicAddress('2606:4700::1111')).toBe(true);
  });
});

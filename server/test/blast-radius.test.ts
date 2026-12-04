import { describe, expect, it, vi } from 'vitest';
import { BlastRadiusResponse } from '@devdigest/shared';
import { buildBlastRadius } from '../src/modules/blast/service.js';
import { readIndexedBlast } from '../src/modules/repo-intel/blast.js';
import { INDEXER_VERSION, MAX_CALLERS_PER_SYMBOL } from '../src/modules/repo-intel/constants.js';
import type { FullSymbolRow, RepoIntelRepository, ResolvedCallerRow } from '../src/modules/repo-intel/repository.js';
import { RepoIntelService } from '../src/modules/repo-intel/service.js';
import type { BlastResult, IndexState } from '../src/modules/repo-intel/types.js';
import type { Container } from '../src/platform/container.js';

const indexState: IndexState = {
  repoId: 'r1', status: 'full', filesIndexed: 10, filesSkipped: 0, durationMs: 12,
  lastIndexedSha: 'indexed-sha', indexerVersion: INDEXER_VERSION, updatedAt: new Date(),
};

describe('blast radius mapping', () => {
  it('groups by declaration, ranks impact, and counts distinct endpoint and cron labels', () => {
    const result: BlastResult = {
      changedSymbols: [
        { name: 'shared', file: 'a.ts', kind: 'function' },
        { name: 'shared', file: 'b.ts', kind: 'function' },
        { name: 'unused', file: 'a.ts', kind: 'function' },
      ],
      callers: [
        { symbol: 'route', file: 'http.ts', line: 4, rank: 2, viaSymbol: 'shared', viaFile: 'b.ts' },
        { symbol: 'job', file: 'cron.ts', line: 7, rank: 1, viaSymbol: 'shared', viaFile: 'b.ts' },
        { symbol: 'route', file: 'http.ts', line: 8, rank: 1, viaSymbol: 'shared', viaFile: 'a.ts' },
      ],
      factsByFile: {
        'http.ts': { endpoints: ['GET /items', 'GET /items'], crons: [] },
        'cron.ts': { endpoints: [], crons: ['0 1 * * *'] },
      },
      impactedEndpoints: ['GET /items'],
      indexedSha: indexState.lastIndexedSha,
      indexStatus: 'partial',
      degraded: true,
      reason: 'index_partial',
    };

    const map = BlastRadiusResponse.parse(buildBlastRadius(result, false));
    expect(map.counts).toEqual({ symbols: 3, callers: 3, endpoints: 1, crons: 1 });
    expect(map.summary).toBe('3 modified symbols, 3 callers, 1 affected endpoint, 1 affected cron job');
    expect(map.indexed_sha).toBe(indexState.lastIndexedSha);
    expect(map.reason).toBe('index_partial');
    expect(map.pr_files_complete).toBe(false);
    expect(map.caller_file_facts).toEqual([
      { file: 'http.ts', endpoints: ['GET /items'], crons: [] },
      { file: 'cron.ts', endpoints: [], crons: ['0 1 * * *'] },
    ]);
    expect(map.downstream).toEqual([
      {
        symbol: 'shared', symbol_file: 'b.ts',
        callers: [{ name: 'route', file: 'http.ts', line: 4 }, { name: 'job', file: 'cron.ts', line: 7 }],
        endpoints_affected: ['GET /items'], crons_affected: ['0 1 * * *'],
      },
      {
        symbol: 'shared', symbol_file: 'a.ts', callers: [{ name: 'route', file: 'http.ts', line: 8 }],
        endpoints_affected: ['GET /items'], crons_affected: [],
      },
      { symbol: 'unused', symbol_file: 'a.ts', callers: [], endpoints_affected: [], crons_affected: [] },
    ]);
  });
});

describe('persisted blast radius', () => {
  it('limits callers separately for declarations with the same name and ignores same-file references', async () => {
    const changedFiles = ['a.ts', 'b.ts'];
    const declarations: FullSymbolRow[] = changedFiles.map((path) => ({
      path, name: 'shared', kind: 'function', line: 1, endLine: 4, exported: true, signature: null,
    }));
    const refs: ResolvedCallerRow[] = changedFiles.flatMap((declFile) =>
      Array.from({ length: MAX_CALLERS_PER_SYMBOL + 1 }, (_, rank) => ({
        declFile, toSymbol: 'shared', fromPath: `caller-${rank}.ts`, line: 2, rank,
      })),
    );
    refs.push({ declFile: 'a.ts', fromPath: 'a.ts', toSymbol: 'shared', line: 2, rank: 100 });
    const repository = {
      getSymbolRows: vi.fn().mockResolvedValueOnce(declarations).mockResolvedValueOnce([]),
      getResolvedCallers: vi.fn().mockResolvedValue(refs),
      getFileFacts: vi.fn().mockResolvedValue([]),
    };

    const result = await readIndexedBlast(repository as unknown as RepoIntelRepository, 'r1', changedFiles, indexState);
    expect(result.callers).toHaveLength(MAX_CALLERS_PER_SYMBOL * 2);
    for (const file of changedFiles) {
      const callers = result.callers.filter((caller) => caller.viaFile === file);
      expect(callers).toHaveLength(MAX_CALLERS_PER_SYMBOL);
      expect(callers[0]?.rank).toBe(MAX_CALLERS_PER_SYMBOL);
      expect(callers.at(-1)?.rank).toBe(1);
    }
    expect(repository.getFileFacts).toHaveBeenCalledOnce();
  });

  it.each([
    ['running', 'partial', 'index_partial'],
    ['failed', 'failed', 'index_failed'],
  ])('withholds caller anchors when the publication is %s', async (publication, indexStatus, reason) => {
    const repository = {
      tryGetIndexState: vi.fn().mockResolvedValue(indexState),
      getIndexPublicationStatus: vi.fn().mockResolvedValue(publication),
      getSymbolRows: vi.fn(),
    };
    const transaction = vi.fn(async (read: (repository: unknown) => Promise<unknown>) => read(repository));
    const service = new RepoIntelService({ config: { repoIntelEnabled: true }, db: {} } as Container);
    Object.assign(service, { repo: { readSnapshot: transaction } });

    await expect(service.getBlastRadius('r1', ['a.ts'])).resolves.toEqual({
      changedSymbols: [], callers: [], impactedEndpoints: [], indexStatus, reason, degraded: true,
    });
    expect(transaction).toHaveBeenCalledOnce();
    expect(repository.getSymbolRows).not.toHaveBeenCalled();
  });
});

import type { BlastRadiusResponse } from '@devdigest/shared';
import type { Container } from '../../platform/container.js';
import { NotFoundError } from '../../platform/errors.js';
import { readPullFileSnapshot } from '../pulls/snapshot.js';
import { emptyBlast } from '../repo-intel/blast.js';
import type { BlastResult } from '../repo-intel/types.js';

export async function readSavedBlast(container: Container, workspaceId: string, prId: string) {
  let pull: Awaited<ReturnType<typeof readPullFileSnapshot>>;
  try {
    return await container.db.transaction(async (tx) => {
      pull = await readPullFileSnapshot(tx, workspaceId, prId);
      if (!pull) throw new NotFoundError('Pull request not found');
      // End the transaction before the caller tries GitHub for missing files.
      const result = pull.complete ? await container.repoIntel.getBlastRadius(pull.repoId, pull.files, tx) : null;
      return { pull, result };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  } catch (error) {
    // A SQL error can abort the transaction, so degrade only after rollback.
    if (!pull?.complete) throw error;
    return { pull, result: emptyBlast('failed', 'index_failed') };
  }
}

export function buildBlastRadius(result: BlastResult, prFilesComplete: boolean): BlastRadiusResponse {
  const callerFileFacts = new Map<string, NonNullable<BlastRadiusResponse['caller_file_facts']>[number]>();
  const groups = new Map(result.changedSymbols.map((symbol) => [
    JSON.stringify([symbol.file, symbol.name]),
    {
      changed: symbol,
      callers: [] as BlastRadiusResponse['downstream'][number]['callers'],
      endpoints: new Set<string>(),
      crons: new Set<string>(),
      rank: -Infinity,
    },
  ]));

  for (const caller of result.callers) {
    const group = groups.get(JSON.stringify([caller.viaFile, caller.viaSymbol]));
    if (!group) continue;
    group.callers.push({ name: caller.symbol, file: caller.file, line: caller.line });
    group.rank = Math.max(group.rank, caller.rank);

    const facts = result.factsByFile?.[caller.file];
    for (const endpoint of facts?.endpoints ?? []) group.endpoints.add(endpoint);
    for (const cron of facts?.crons ?? []) group.crons.add(cron);
    if (facts && (facts.endpoints.length || facts.crons.length) && !callerFileFacts.has(caller.file)) {
      callerFileFacts.set(caller.file, {
        file: caller.file,
        endpoints: [...new Set(facts.endpoints)].sort(),
        crons: [...new Set(facts.crons)].sort(),
      });
    }
  }

  const ranked = [...groups.values()].sort((a, b) =>
    b.rank - a.rank || a.changed.file.localeCompare(b.changed.file, 'en') ||
    a.changed.name.localeCompare(b.changed.name, 'en'));
  const downstream = ranked.map(({ changed, callers, endpoints, crons }) => ({
    symbol: changed.name,
    symbol_file: changed.file,
    callers,
    endpoints_affected: [...endpoints].sort(),
    crons_affected: [...crons].sort(),
  }));
  const counts = {
    symbols: ranked.length,
    callers: downstream.reduce((count, group) => count + group.callers.length, 0),
    endpoints: new Set(downstream.flatMap((group) => group.endpoints_affected)).size,
    crons: new Set(downstream.flatMap((group) => group.crons_affected)).size,
  };

  return {
    changed_symbols: ranked.map((group) => group.changed),
    downstream,
    ...(result.factsByFile && { caller_file_facts: [...callerFileFacts.values()] }),
    counts,
    summary: [
      `${counts.symbols} modified ${counts.symbols === 1 ? 'symbol' : 'symbols'}`,
      `${counts.callers} ${counts.callers === 1 ? 'caller' : 'callers'}`,
      `${counts.endpoints} affected ${counts.endpoints === 1 ? 'endpoint' : 'endpoints'}`,
      `${counts.crons} affected cron ${counts.crons === 1 ? 'job' : 'jobs'}`,
    ].join(', '),
    index_status: result.indexStatus,
    degraded: result.degraded,
    reason: result.reason ?? null,
    indexed_sha: result.indexedSha ?? null,
    pr_files_complete: prFilesComplete,
  };
}

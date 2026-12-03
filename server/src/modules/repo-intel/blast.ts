import { MAX_CALLERS_PER_SYMBOL } from './constants.js';
import type { FullSymbolRow, RepoIntelRepository } from './repository.js';
import type { BlastCallerRow, BlastResult, DegradedReason, IndexState, IndexStatus } from './types.js';

export function emptyBlast(indexStatus: IndexStatus, reason: DegradedReason): BlastResult {
  return { changedSymbols: [], callers: [], impactedEndpoints: [], indexStatus, degraded: true, reason };
}

export async function readIndexedBlast(
  repository: RepoIntelRepository,
  repoId: string,
  changedFiles: string[],
  state: IndexState,
): Promise<BlastResult> {
  if (state.publishing) return emptyBlast('partial', 'index_partial');
  if (state.status === 'failed') return emptyBlast('failed', 'index_failed');
  if (state.status === 'degraded' || !state.lastIndexedSha) {
    return emptyBlast('degraded', state.degradedReason ?? 'no_data');
  }

  const reason = state.status === 'partial' ? state.degradedReason ?? 'index_partial' : undefined;
  const result: BlastResult = {
    changedSymbols: [], callers: [], impactedEndpoints: [],
    indexStatus: state.status, indexedSha: state.lastIndexedSha, degraded: !!reason, reason,
  };
  // These stamps can follow older index rows without replacing their contents.
  if (state.filesIndexed === 0 || changedFiles.length === 0) return result;

  const declarations = new Map<string, BlastResult['changedSymbols'][number]>();
  for (const symbol of await repository.getSymbolRows(repoId, changedFiles)) {
    if (symbol.name.includes('.')) continue; // The index also emits qualified method names.
    const key = declarationKey(symbol.path, symbol.name);
    if (!declarations.has(key)) declarations.set(key, { file: symbol.path, name: symbol.name, kind: symbol.kind });
  }
  result.changedSymbols = [...declarations.values()];
  if (declarations.size === 0) return result;

  const names = [...new Set(result.changedSymbols.map((symbol) => symbol.name))];
  const references = await repository.getResolvedCallers(repoId, changedFiles, names);
  const sourceFiles = [...new Set(references.map((row) => row.fromPath))];
  const symbolsByFile = new Map<string, FullSymbolRow[]>();
  for (const symbol of await repository.getSymbolRows(repoId, sourceFiles)) {
    const symbols = symbolsByFile.get(symbol.path);
    if (symbols) symbols.push(symbol);
    else symbolsByFile.set(symbol.path, [symbol]);
  }

  // Use the first occurrence within one caller and keep a stable order for equal rank.
  references.sort((a, b) => b.rank - a.rank || a.fromPath.localeCompare(b.fromPath, 'en') || a.line - b.line);
  const seenCallers = new Set<string>();
  const callerCounts = new Map<string, number>();
  for (const { fromPath, declFile, toSymbol, line, rank } of references) {
    if (!declFile || declFile === fromPath || line < 1) continue;
    const key = declarationKey(declFile, toSymbol);
    const count = callerCounts.get(key) ?? 0;
    if (!declarations.has(key) || count >= MAX_CALLERS_PER_SYMBOL) continue;
    const enclosing = enclosingSymbol(symbolsByFile.get(fromPath) ?? [], line);
    const symbol = enclosing?.name ?? fromPath.split('/').pop() ?? fromPath;
    const callerKey = JSON.stringify([key, fromPath, symbol, enclosing?.line]);
    if (seenCallers.has(callerKey)) continue;
    seenCallers.add(callerKey);
    callerCounts.set(key, count + 1);
    const caller: BlastCallerRow = { file: fromPath, symbol, viaSymbol: toSymbol, viaFile: declFile, line, rank };
    result.callers.push(caller);
  }

  const callerFiles = [...new Set(result.callers.map((caller) => caller.file))];
  const facts = await repository.getFileFacts(repoId, callerFiles);
  result.factsByFile = Object.fromEntries(facts.map(({ filePath, endpoints, crons }) => [filePath, { endpoints, crons }]));
  result.impactedEndpoints = [...new Set(facts.flatMap((file) => file.endpoints))].sort();
  return result;
}

function declarationKey(file: string, name: string) {
  return JSON.stringify([file, name]);
}

function enclosingSymbol(symbols: FullSymbolRow[], line: number) {
  return symbols.filter((symbol) =>
    !symbol.name.includes('.') && symbol.line !== null && symbol.line <= line &&
    (symbol.endLine === null || line <= symbol.endLine),
  ).sort((a, b) => (b.line ?? 0) - (a.line ?? 0) || (a.endLine ?? Infinity) - (b.endLine ?? Infinity))[0];
}

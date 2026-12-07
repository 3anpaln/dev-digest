import { appendFile, mkdir, open, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const header = [
  '# Workflow retrospectives',
  '',
  '| Run date | Workflow | Run key | Mode | Coverage | Input tokens | Cached input | Output tokens | Total tokens | Tool calls | Elapsed ms | Peak subagents | Next action |',
  '| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
  '',
].join('\n');

function cell(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error('Invalid ledger text.');
  return value.trim().replace(/[\r\n\t]+/g, ' ').replaceAll('\\', '&#92;').replaceAll('|', '&#124;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function metric(value) {
  if (value === null || value === undefined) return 'unknown';
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid ledger metric.');
  return value;
}

function makeEntry(entry) {
  const { runDate, runKey, mode, coverage, workflow, action } = entry;
  const date = new Date(runDate);
  if (typeof runDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(runDate) || !Number.isFinite(+date)
      || date.toISOString().slice(0, 10) !== runDate || typeof runKey !== 'string' || !/^[a-z0-9_-]{1,64}$/.test(runKey)
      || !['quick', 'deep'].includes(mode)) {
    throw new Error('Invalid run date, key, or mode.');
  }
  if (Number.isInteger(entry.cachedInputTokens) && Number.isInteger(entry.inputTokens)
      && entry.cachedInputTokens > entry.inputTokens) throw new Error('Cached input exceeds input tokens.');
  const metrics = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'totalTokens', 'toolCalls', 'elapsedMs', 'peakSubagents'];
  const cells = [runDate, cell(workflow, 120), runKey, mode, cell(coverage, 100),
    ...metrics.map((field) => metric(entry[field])), cell(action, 240)];
  return '| ' + cells.join(' | ') + ' |\n';
}

async function main() {
  const { values } = parseArgs({ options: { project: { type: 'string', default: process.cwd() } } });
  let json = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    json += chunk;
    if (json.length > 16_384) throw new Error('Ledger entry is too long.');
  }
  const entry = JSON.parse(json);
  const row = makeEntry(entry);
  const dir = join(values.project, 'docs', 'retros');
  const ledger = join(dir, 'ledger.md');
  const lock = join(dir, '.ledger.lock');
  await mkdir(dir, { recursive: true });
  const handle = await open(lock, 'wx');
  try {
    const existing = await readFile(ledger, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    const duplicate = existing.split(/\r?\n/).some((line) => {
      const cells = line.split('|');
      return cells[3]?.trim() === entry.runKey && cells[4]?.trim() === entry.mode;
    });
    if (duplicate) {
      console.log('Retro already recorded for this run and mode.');
      return;
    }
    const prefix = existing ? (existing.endsWith('\n') ? '' : '\n') : header;
    await appendFile(ledger, prefix + row, 'utf8');
    console.log('Recorded workflow retro in docs/retros/ledger.md.');
  } finally {
    await handle.close();
    await unlink(lock);
  }
}

main().catch((error) => {
  const known = /^(Invalid ledger|Invalid run date|Cached input exceeds|Ledger entry is too long)/;
  const message = error.code === 'EEXIST'
    ? 'The ledger is locked by another writer. Retry after it finishes.'
    : 'Unable to record retro. Check JSON input and ledger access.';
  console.error(known.test(error.message) ? error.message : message);
  process.exitCode = 1;
});

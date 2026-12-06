import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const collector = fileURLToPath(new URL('./collect.mjs', import.meta.url));
const recorder = fileURLToPath(new URL('./record.mjs', import.meta.url));
const zero = Date.parse('2026-12-06T10:00:00Z');
const at = (seconds) => new Date(zero + seconds * 1000).toISOString();
const row = (seconds, type, payload, ordinal) => ({ timestamp: at(seconds), ordinal, type, payload });
const meta = (seconds, id, extra) => row(seconds, 'session_meta', { id, ...extra });
const event = (seconds, type, turn_id) => row(seconds, 'event_msg', { type, turn_id });
const start = (seconds, turn) => event(seconds, 'task_started', turn);
const end = (seconds, turn) => event(seconds, 'task_complete', turn);
const tokens = (input, cache, output) =>
  ({ input_tokens: input, cached_input_tokens: cache, output_tokens: output, total_tokens: input + output });
const response = (seconds, thread_id, turn_id, response_id, input, cache, output, ordinal) =>
  row(seconds, 'token_usage_record', { thread_id, turn_id, response_id, usage: tokens(input, cache, output) }, ordinal);
const snapshot = (seconds, input, cache, output) =>
  row(seconds, 'event_msg', { type: 'token_count', info: { total_token_usage: tokens(input, cache, output) } });
const tool = (seconds, call_id, name, type = 'function_call') =>
  row(seconds, 'response_item', { type, call_id, name });
const toolOutput = (seconds, call_id, output) =>
  row(seconds, 'response_item', { type: 'function_call_output', call_id, output });

async function fixture(t, files = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'workflow-retro-'));
  const paths = Object.keys(files).map((name) => join(dir, 'rollout-' + name + '.jsonl'));
  t.after(async () => {
    for (const path of paths) await unlink(path);
    await rmdir(dir);
  });
  await Promise.all(Object.values(files).map((records, index) =>
    writeFile(paths[index], records.map((record) => typeof record === 'string' ? record : JSON.stringify(record)).join('\n'))));
  return dir;
}

function collect(dir, ...args) {
  const result = spawnSync(process.execPath, [collector, '--log-dir', dir, ...args], {
    encoding: 'utf8', env: { ...process.env, CODEX_THREAD_ID: 'root' },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('measures the last complete workflow across descendants and reused agents', async (t) => {
  const dir = await fixture(t, {
    root: [
      meta(0, 'root'), start(1, 'prior'), response(2, 'root', 'prior', 'prior-1', 900, 800, 50), end(3, 'prior'),
      start(10, 'run'), response(11, 'root', 'run', 'root-1', 100, 70, 10), tool(12, 'spawn', 'spawn_agent'),
      toolOutput(12.5, 'spawn', { agent_id: 'a' }), tool(15, 'root-call', 'tool'),
      tool(15, 'root-call', 'tool'), toolOutput(16, 'root-call', 'private tool output'),
      tool(36, 'follow', 'followup_task'), end(50, 'run'),
      start(51, 'retro'), response(52, 'root', 'retro', 'retro-1', 2000, 1700, 200),
    ],
    a: [
      meta(12.5, 'a', { parent_thread_id: 'root', subagent_history_start_ordinal: 10 }),
      response(13, 'a', 'run', 'copied', 9999, 9000, 25, 5),
      start(14, 'a1'), response(15, 'a', 'a1', 'a-1', 150, 100, 20), tool(16, 'spawn', 'spawn_agent'),
      toolOutput(16.5, 'spawn', { agent_id: 'b' }), end(28, 'a1'),
      start(37, 'a2'), response(38, 'a', 'a2', 'a-2', 180, 110, 30), end(40, 'a2'),
      start(51, 'later'), response(52, 'a', 'later', 'a-3', 500, 450, 50), end(53, 'later'),
    ],
    b: [
      meta(16.5, 'b', { source: { subagent: { thread_spawn: { parent_thread_id: 'a', agent_role: 'reviewer' } } } }),
      start(18, 'b1'), response(20, 'b', 'b1', 'b-1', 90, 60, 7),
      response(20, 'b', 'b1', 'b-1', 90, 60, 7), tool(21, 'b-call', 'patch', 'custom_tool_call'), end(37, 'b1'),
      start(40, 'b2'), response(41, 'b', 'b2', 'b-2', 120, 80, 8), end(46, 'b2'),
    ],
    unrelated: [meta(13, 'other'), start(14, 'x'), response(15, 'other', 'x', 'x-1', 1000, 0, 100), end(16, 'x')],
  });
  const report = collect(dir);
  assert.equal(report.from, at(10));
  assert.equal(report.to, at(50));
  assert.equal(report.elapsedMs, 40_000);
  assert.equal(report.coverage, 'observed');
  assert.equal(report.peakSubagents, 2);
  assert.deepEqual(report.totals.root.usage, tokens(100, 70, 10));
  assert.deepEqual(report.totals.descendants.usage, tokens(540, 350, 65));
  assert.deepEqual(report.totals.combined.usage, tokens(640, 420, 75));
  assert.equal(report.totals.combined.cacheReadShare, 420 / 640);
  assert.equal(report.totals.combined.toolCallCount, 5);
  assert.deepEqual(report.agents.map(({ depth, activeMs, firstResponseInputTokens }) =>
    [depth, activeMs, firstResponseInputTokens]), [[0, 40_000, 100], [1, 17_000, 150], [2, 25_000, 90]]);
  assert.equal(collect(dir, '--root', 'b').runKey, report.runKey);
  assert.equal(collect(dir, '--from', at(28), '--to', at(50)).peakSubagents, 1);
  assert.doesNotMatch(JSON.stringify(report), /private tool output|copied|root-1/);
});

test('uses legacy deltas and reports missing children and cut-off turns as partial', async (t) => {
  const dir = await fixture(t, {
    root: [
      meta(0, 'root'), start(1, 'prior'), snapshot(2, 100, 40, 5), end(3, 'prior'),
      start(10, 'run'), snapshot(11, 160, 60, 9), tool(12, 'spawn', 'spawn_agent'),
      toolOutput(13, 'spawn', { agent_id: 'missing' }), snapshot(14, 160, 60, 9), end(20, 'run'),
      start(21, 'retro'), response(22, 'root', 'retro', 'later-1', 1000, 900, 100),
    ],
    child: [meta(12, 'child', { parent_thread_id: 'root' }), start(15, 'child1'), '{"truncated":'],
  });
  const report = collect(dir);
  assert.equal(report.coverage, 'partial');
  assert.equal(report.agents[0].usageSource, 'cumulative');
  assert.deepEqual(report.totals.root.usage, tokens(60, 20, 4));
  assert.equal(report.totals.descendants.usage, null);
  assert.equal(report.peakSubagents, null);
  assert.deepEqual(report.agents[0].gaps, { missingChildRollouts: 1 });
  assert.deepEqual(report.agents[1].gaps, { malformedRecords: 1, incompleteTurns: 1, cumulativeCoverage: 1, usageUnavailable: 1 });
});

test('leaves a legacy counter without a baseline unknown', async (t) => {
  const dir = await fixture(t, {
    root: [meta(0, 'root'), start(10, 'run'), snapshot(11, 900, 100, 25), end(20, 'run')],
  });
  const report = collect(dir);
  assert.equal(report.coverage, 'partial');
  assert.equal(report.totals.root.usage, null);
  assert.equal(report.agents[0].gaps.ambiguousCounters, 1);
});

test('records quick and deep entries with unknowns and skips a repeated run and mode', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'workflow-retro-'));
  const ledger = join(dir, 'docs', 'retros', 'ledger.md');
  t.after(async () => {
    await unlink(ledger);
    await rmdir(join(dir, 'docs', 'retros'));
    await rmdir(join(dir, 'docs'));
    await rmdir(dir);
  });
  const run = (entry) => spawnSync(process.execPath, [recorder, '--project', dir], {
    input: JSON.stringify(entry), encoding: 'utf8',
  });
  const entry = { runDate: '2026-12-06', runKey: 'test-run', workflow: 'Nested | audit', mode: 'quick',
    coverage: 'Partial, root only', inputTokens: 75, cachedInputTokens: 15, action: 'Measure child usage.' };
  assert.equal(run(entry).status, 0);
  assert.match(run({ ...entry, action: 'changed' }).stdout, /already recorded/);
  assert.equal(run({ ...entry, mode: 'deep', peakSubagents: 2 }).status, 0);
  assert.equal(run({ ...entry, runKey: 'invalid', cachedInputTokens: 100 }).status, 1);
  const content = await readFile(ledger, 'utf8');
  assert.equal(content.split('\n').filter((line) => line.includes(' | test-run | ')).length, 2);
  assert.match(content, /Nested &#124; audit/);
  assert.match(content, /75 \| 15 \| unknown \| unknown/);
  assert.doesNotMatch(content, /changed|invalid/);
});

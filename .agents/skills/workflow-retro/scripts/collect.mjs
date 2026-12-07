import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

const fields = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'total_tokens'];
const callTypes = new Set(['function_call', 'custom_tool_call', 'mcp_call', 'web_search_call', 'multi_agent_call']);
const hasId = (value) => typeof value === 'string' && value.length > 0;
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
const sum = (values) => values.reduce((total, value) => total + value, 0);
const validUsage = (usage) => fields.every((field) => Number.isSafeInteger(usage?.[field]) && usage[field] >= 0)
  && usage.cached_input_tokens <= usage.input_tokens;

async function* rolloutFiles(dir, diagnostics) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') diagnostics.unreadableDirectories++;
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* rolloutFiles(path, diagnostics);
    if (entry.isFile() && /^rollout-.*\.jsonl$/i.test(entry.name)) yield path;
  }
}

async function* lines(path) {
  const input = createReadStream(path, { encoding: 'utf8' });
  const reader = createInterface({ input, crlfDelay: Infinity });
  try {
    yield* reader;
  } finally {
    reader.close();
    input.destroy();
  }
}

async function indexRollouts(dirs, diagnostics) {
  const threads = new Map();
  for (const dir of dirs) {
    for await (const path of rolloutFiles(dir, diagnostics)) {
      try {
        for await (const line of lines(path)) {
          const row = JSON.parse(line);
          const meta = row.payload;
          if (row.type !== 'session_meta' || !hasId(meta?.id)) {
            diagnostics.unreadableHeaders++;
            break;
          }
          const spawn = meta.source?.subagent?.thread_spawn;
          const parent = meta.parent_thread_id ?? spawn?.parent_thread_id;
          const prior = threads.get(meta.id);
          if (prior) {
            prior.paths.push(path);
            prior.conflictingParent ||= prior.parent !== parent;
          } else {
            const role = spawn?.agent_role;
            threads.set(meta.id, {
              id: meta.id, parent, paths: [path], created: Date.parse(meta.timestamp ?? row.timestamp),
              historyStart: meta.subagent_history_start_ordinal,
              role: typeof role === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(role) ? role : 'unknown',
            });
          }
          break;
        }
      } catch {
        diagnostics.unreadableHeaders++;
      }
    }
  }
  return threads;
}

function resolveTree(threads, threadId) {
  let root = threads.get(threadId);
  const visited = new Set();
  while (root?.parent) {
    if (visited.has(root.id)) throw new Error('The rollout metadata contains a parent cycle.');
    visited.add(root.id);
    root = threads.get(root.parent);
  }
  if (!root) throw new Error('Root rollout unavailable. Supply --root and, if needed, --log-dir.');

  const children = new Map();
  for (const thread of threads.values()) {
    if (!children.has(thread.parent)) children.set(thread.parent, []);
    children.get(thread.parent).push(thread);
  }
  const tree = [{ ...root, depth: 0 }];
  for (const parent of tree) {
    for (const child of children.get(parent.id) ?? []) tree.push({ ...child, depth: parent.depth + 1 });
  }
  return tree;
}

function spawnResult(payload) {
  let value = payload.output;
  if (typeof value === 'string' && value.length <= 4096) {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return {
    child: value?.agent_id ?? value?.thread_id,
    acknowledged: hasId(value?.task_name),
  };
}

function project(row, thread, log) {
  const payload = row.payload;
  const time = Date.parse(row.timestamp);
  if (!payload || !Number.isFinite(time)) return;
  if (Number.isInteger(row.ordinal) && row.ordinal < thread.historyStart) return;
  if (time < thread.created) return;

  if (row.type === 'token_usage_record') {
    if (payload.thread_id !== thread.id) return;
    log.responses.push({ time, id: payload.response_id, turn: payload.turn_id, usage: payload.usage });
  } else if (row.type === 'event_msg') {
    if (payload.type === 'token_count' && payload.info?.total_token_usage) {
      log.snapshots.push({ time, usage: payload.info.total_token_usage });
    }
    if (hasId(payload.turn_id) && ['task_started', 'task_complete', 'turn_aborted'].includes(payload.type)) {
      log.lifecycle.push({ time, turn: payload.turn_id, type: payload.type });
    }
  } else if (row.type === 'response_item') {
    if (callTypes.has(payload.type)) {
      const id = payload.call_id ?? payload.id;
      const kind = ['spawn_agent', 'followup_task', 'wait_agent'].includes(payload.name) ? payload.name : payload.type;
      log.calls.push({ time, id, kind });
      if (kind === 'spawn_agent' && hasId(id)) log.spawnCalls.add(id);
    } else if (typeof payload.type === 'string' && payload.type.endsWith('_output') && log.spawnCalls.has(payload.call_id)) {
      log.spawnResults.set(payload.call_id, spawnResult(payload));
    }
  }
}

async function readThread(thread) {
  const log = { lifecycle: [], responses: [], snapshots: [], calls: [], spawnCalls: new Set(), spawnResults: new Map(),
    unreadable: 0, malformed: 0 };
  for (const path of thread.paths) {
    try {
      for await (const line of lines(path)) {
        if (line.trim() === '') continue;
        let row;
        try { row = JSON.parse(line); } catch { log.malformed++; continue; }
        if (!row || typeof row !== 'object') {
          log.malformed++;
          continue;
        }
        project(row, thread, log);
      }
    } catch {
      log.unreadable++;
    }
  }
  for (const events of [log.lifecycle, log.responses, log.snapshots, log.calls]) events.sort((a, b) => a.time - b.time);
  return log;
}

function getTurns(log) {
  const turns = new Map();
  for (const event of log.lifecycle) {
    if (!turns.has(event.turn)) turns.set(event.turn, { id: event.turn });
    const turn = turns.get(event.turn);
    if (event.type === 'task_started') turn.start ??= event.time;
    else {
      turn.end ??= event.time;
      turn.complete ??= event.type === 'task_complete';
    }
  }
  return [...turns.values()];
}

function selectWindow(rootLog, from, to) {
  if (from !== undefined || to !== undefined) {
    const start = Date.parse(from);
    const end = Date.parse(to);
    if (!from?.endsWith('Z') || !to?.endsWith('Z') || !Number.isFinite(start) || !(end > start)) {
      throw new Error('Supply both --from and --to as increasing UTC ISO timestamps ending in Z.');
    }
    return { start, end };
  }
  const last = getTurns(rootLog).filter((turn) => turn.complete && turn.end > turn.start)
    .sort((a, b) => b.end - a.end)[0];
  if (!last) throw new Error('No completed root turn found. Supply explicit --from and --to bounds.');
  return { start: last.start, end: last.end };
}

function overlaps(turn, window) {
  return (turn.start ?? turn.end) < window.end && (turn.end ?? window.end) > window.start;
}

function tallyUsage(log, turns, window, contains, gaps) {
  const usage = Object.fromEntries(fields.map((field) => [field, 0]));
  const responses = log.responses.filter((response) => contains(response.time));
  let count = 0;
  let firstResponseInputTokens = null;
  const add = (increment) => {
    count++;
    for (const field of fields) usage[field] += increment[field];
  };
  if (responses.length) {
    const seen = new Set();
    const covered = new Set();
    for (const response of responses) {
      if (seen.has(response.id)) continue;
      if (!hasId(response.id) || !validUsage(response.usage)) {
        gaps.invalidUsage = (gaps.invalidUsage ?? 0) + 1;
        continue;
      }
      seen.add(response.id);
      covered.add(response.turn);
      firstResponseInputTokens ??= response.usage.input_tokens;
      add(response.usage);
    }
    const missing = turns.filter((turn) => !covered.has(turn.id)).length;
    if (missing) gaps.turnsWithoutUsage = missing;
  } else {
    let previous;
    for (const snapshot of log.snapshots) {
      if (snapshot.time >= window.end) break;
      if (contains(snapshot.time)) {
        const delta = previous && Object.fromEntries(fields.map((field) => [field, snapshot.usage[field] - previous[field]]));
        if (validUsage(delta)) add(delta);
        else gaps.ambiguousCounters = (gaps.ambiguousCounters ?? 0) + 1;
      }
      previous = validUsage(snapshot.usage) ? snapshot.usage : undefined;
    }
    if (turns.length && (!count || turns.length > 1 || turns.some((turn) => turn.start < window.start || turn.end > window.end))) {
      gaps.cumulativeCoverage = 1;
    }
  }
  if (!count && (turns.length || log.calls.some((call) => contains(call.time)))) gaps.usageUnavailable = 1;
  return {
    usage: count ? usage : null,
    usageSource: count ? (responses.length ? 'responses' : 'cumulative') : null,
    firstResponseInputTokens,
  };
}

function intervalMetrics(turns, window, gaps) {
  const intervals = [];
  for (const turn of turns) {
    if (turn.start === undefined || turn.end === undefined || turn.end < turn.start) {
      gaps.incompleteTurns = (gaps.incompleteTurns ?? 0) + 1;
      continue;
    }
    const start = Math.max(window.start, turn.start);
    const end = Math.min(window.end, turn.end);
    if (end > start) intervals.push([start, end]);
  }
  // Count an agent once even if its own logged turns overlap.
  const merged = [];
  for (const [start, end] of intervals.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

function measureThread(thread, log, byId, window) {
  const contains = (time) => time >= window.start && time < window.end;
  const turns = getTurns(log).filter((turn) => overlaps(turn, window));
  const gaps = {};
  if (log.malformed) gaps.malformedRecords = log.malformed;
  if (log.unreadable) gaps.unreadableFiles = log.unreadable;
  if (thread.conflictingParent) gaps.conflictingParent = 1;
  if (thread.paths.length > 1) gaps.multipleRollouts = thread.paths.length;
  const intervals = intervalMetrics(turns, window, gaps);

  const calls = new Map();
  for (const call of log.calls) {
    if (!contains(call.time)) continue;
    if (!hasId(call.id)) gaps.callsWithoutId = (gaps.callsWithoutId ?? 0) + 1;
    else if (!calls.has(call.id)) calls.set(call.id, call.kind);
  }
  const toolCalls = {};
  let opaqueSpawns = 0;
  const linkedSpawns = new Set();
  for (const [id, kind] of calls) {
    toolCalls[kind] = (toolCalls[kind] ?? 0) + 1;
    if (kind !== 'spawn_agent') continue;
    const result = log.spawnResults.get(id);
    if (hasId(result?.child) && byId.get(result.child)?.parent === thread.id) linkedSpawns.add(result.child);
    else if (hasId(result?.child)) gaps.missingChildRollouts = (gaps.missingChildRollouts ?? 0) + 1;
    else if (result?.acknowledged || !result) opaqueSpawns++;
  }
  const unclaimedChildren = [...byId.values()].filter((child) =>
    child.parent === thread.id && contains(child.created) && !linkedSpawns.has(child.id)).length;
  if (opaqueSpawns > unclaimedChildren) gaps.unresolvedSpawns = opaqueSpawns - unclaimedChildren;
  if (!turns.length && (calls.size || contains(thread.created) || thread.depth === 0)) gaps.turnTimingUnavailable = 1;

  const tokenMetrics = tallyUsage(log, turns, window, contains, gaps);
  if (!turns.length && !calls.size && !tokenMetrics.usage && !contains(thread.created) && thread.depth !== 0 && !log.unreadable) return null;
  return {
    id: hash(thread.id), parent: thread.parent ? hash(thread.parent) : null,
    depth: thread.depth, role: thread.depth === 0 ? 'root' : thread.role,
    ...tokenMetrics,
    toolCalls, toolCallCount: calls.size,
    activeMs: turns.length && !gaps.incompleteTurns ? sum(intervals.map(([start, end]) => end - start)) : null,
    intervals, gaps,
  };
}

function totals(agents) {
  const known = agents.filter((agent) => agent.usage);
  const usage = known.length || !agents.length
    ? Object.fromEntries(fields.map((field) => [field, sum(known.map((agent) => agent.usage[field]))]))
    : null;
  return {
    usage,
    cacheReadShare: usage?.input_tokens ? usage.cached_input_tokens / usage.input_tokens : null,
    toolCallCount: sum(agents.map((agent) => agent.toolCallCount)),
    agentsWithUsage: known.length,
    agents: agents.length,
  };
}

function peakConcurrency(agents) {
  const points = agents.flatMap((agent) => agent.intervals.flatMap(([start, end]) => [[start, 1], [end, -1]]));
  points.sort(([time, delta], [otherTime, otherDelta]) => time - otherTime || delta - otherDelta);
  let active = 0;
  let peak = 0;
  for (const [, delta] of points) {
    active += delta;
    peak = Math.max(peak, active);
  }
  return peak;
}

async function collect({ root, from, to, dirs }) {
  const diagnostics = { unreadableDirectories: 0, unreadableHeaders: 0 };
  const index = await indexRollouts(dirs, diagnostics);
  const tree = resolveTree(index, root);
  const rootLog = await readThread(tree[0]);
  const window = selectWindow(rootLog, from, to);
  const agents = [];
  for (const thread of tree) {
    if (thread.created >= window.end) continue;
    const log = thread.depth === 0 ? rootLog : await readThread(thread);
    const measurement = measureThread(thread, log, index, window);
    if (measurement) agents.push(measurement);
  }
  const descendants = agents.filter((agent) => agent.depth > 0);
  const partial = Object.values(diagnostics).some(Boolean) || agents.some((agent) => Object.keys(agent.gaps).length);
  const peak = peakConcurrency(descendants);
  const incompleteTiming = descendants.some((agent) => agent.gaps.incompleteTurns || agent.gaps.turnTimingUnavailable);
  const discoveryGap = agents.some((agent) => agent.gaps.missingChildRollouts || agent.gaps.unresolvedSpawns);
  return {
    runKey: hash([tree[0].id, window.start, window.end]),
    from: new Date(window.start).toISOString(), to: new Date(window.end).toISOString(),
    elapsedMs: window.end - window.start,
    coverage: partial ? 'partial' : 'observed',
    peakSubagents: peak || (!incompleteTiming && !discoveryGap && !partial) ? peak : null,
    totals: { root: totals(agents.filter((agent) => agent.depth === 0)), descendants: totals(descendants), combined: totals(agents) },
    agents: agents.map(({ intervals, ...agent }) => agent),
    diagnostics,
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    root: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, 'log-dir': { type: 'string' },
  } });
  const root = values.root ?? process.env.CODEX_THREAD_ID;
  if (!root) throw new Error('Current thread ID unavailable. Supply --root.');
  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  const dirs = values['log-dir'] ? [values['log-dir']] : [join(home, 'sessions'), join(home, 'archived_sessions')];
  console.log(JSON.stringify(await collect({ root, from: values.from, to: values.to, dirs }), null, 2));
}

// Keep errors free of command arguments, local paths, and raw log content.
main().catch((error) => {
  const known = /^(Root rollout unavailable|The rollout metadata|Supply both|No completed root turn|Current thread ID unavailable)/;
  console.error(known.test(error.message) ? error.message : 'Unable to collect rollout metrics. Check the arguments and log access.');
  process.exitCode = 1;
});

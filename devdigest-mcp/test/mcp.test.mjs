import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { localOrigin } from '../dist/backend.js';

const agentId = 'ae195006-6877-4592-9172-fe883509e716';
const repoId = 'c27ad226-4d80-403e-803f-31deb3c449e4';
const prId = '3072cd7d-48c4-4967-82a6-4e36f09e7fd9';
const runId = '3ec817af-33f1-4142-887f-26d7213093e5';
const findingId = 'c8fb8a10-8660-451c-a3a9-0ca098dd8f2f';
const commit = 'e'.repeat(40);
const earlierCommit = 'f'.repeat(40);
const runArgs = { repo: 'owner/project', pr: 42, agent: agentId };
const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const finding = {
  id: findingId, severity: 'WARNING', title: 'Await the write',
  file: 'src/reviews/run.ts', start_line: 7, end_line: 8,
};
const completed = {
  run_id: runId, status: 'done', verdict: 'comment',
  counts: { critical: 0, warning: 1, suggestion: 0 },
  findings: [finding],
};
const usage = {
  partial: false,
  intent: {
    usage_id: '09bb864e-153b-4630-90bb-139ac44ea88e',
    model: 'intent-model', requests: 1, outcome: 'failed', last_attempt: 'output_limit',
    tokens_in: 100, tokens_out: 1000,
    costs: { provider_usd: 0.001, estimated_usd: 0, unknown_requests: 0 },
  },
  review: {
    model: 'review-model', requests: 2, outcome: 'succeeded',
    retries: { structured_output: 1, transport: 0 },
    costs: { provider_usd: 0.005, estimated_usd: 0, unknown_requests: 0 },
  },
};

async function fakeApi(t, routes) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const key = req.method + ' ' + url.pathname;
    requests.push(key);
    const send = (body, status = 200, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    const route = routes[key];
    if (route === undefined) return send({ error: { code: 'not_found', message: 'Missing' } }, 404);
    if (typeof route === 'function') return route({ req, res, url, send });
    send(route);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: 'http://127.0.0.1:' + server.address().port, requests };
}

async function connect(t, origin, { modern = false, waitSeconds = '5' } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: { DEVDIGEST_API_BASE_URL: origin, DEVDIGEST_REVIEW_WAIT_SECONDS: waitSeconds },
    stderr: 'pipe',
  });
  const diagnostics = [];
  transport.stderr?.on('data', chunk => diagnostics.push(String(chunk)));
  const client = new Client({ name: 'devdigest-test', version: '1.0.0' },
    modern ? { versionNegotiation: { mode: 'auto' } } : {});
  t.after(() => client.close());
  await client.connect(transport);
  return { client, diagnostics };
}

function call(client, name, args = {}, options) {
  return client.callTool({ name, arguments: args }, options);
}

function payload(result) {
  const fallback = JSON.parse(result.content[0].text);
  if (result.structuredContent) assert.deepEqual(fallback, result.structuredContent);
  return fallback;
}

test('static catalog and blast radius validation work offline in both MCP protocol eras', async t => {
  for (const modern of [false, true]) {
    const { client, diagnostics } = await connect(t, 'http://127.0.0.1:1', { modern });
    assert.equal(client.getProtocolEra(), modern ? 'modern' : 'legacy');
    const catalog = await client.listTools();
    const catalogBytes = Buffer.byteLength(JSON.stringify(catalog));
    assert.ok(catalogBytes <= 6 * 1024, `${catalogBytes} bytes in ${client.getProtocolEra()} catalog`);
    assert.deepEqual(catalog.tools.map(tool => tool.name),
      ['list_agents', 'run_agent_on_pr', 'get_findings', 'get_conventions', 'get_blast_radius']);
    const writer = catalog.tools.find(tool => tool.name === 'run_agent_on_pr');
    assert.deepEqual(writer.inputSchema.required, ['repo', 'pr', 'agent']);
    assert.equal(writer.annotations.idempotentHint, false);
    assert.ok(catalog.tools.filter(tool => tool.name !== writer.name)
      .every(tool => tool.annotations.readOnlyHint));
    assert.equal(payload(await call(client, 'run_agent_on_pr', { ...runArgs, pr: '42' })).code, 'invalid_input');
    const blast = catalog.tools.find(tool => tool.name === 'get_blast_radius');
    assert.deepEqual(blast.inputSchema.required, ['repo', 'pr']);
    const invalid = await call(client, blast.name, { repo: 'owner/project', pr: 0 });
    assert.equal(invalid.isError, true);
    assert.equal(payload(invalid).code, 'invalid_input');
    assert.equal(payload(await call(client, blast.name, { repo: 'owner/project', pr: 42 })).code, 'backend_unavailable');
    assert.equal(payload(await call(client, 'list_agents')).code, 'backend_unavailable');
    await client.close();
    assert.deepEqual(diagnostics, []);
  }
});

test('blast radius preserves the API map and makes only scoped reads', async t => {
  const map = blastMap(2);
  const api = await fakeApi(t, {
    'GET /repos': [{ id: repoId, full_name: 'owner/project' }],
    [`GET /repos/${repoId}/pulls/by-number/42`]: { id: prId },
    [`GET /pulls/${prId}/blast`]: map,
  });
  const { client } = await connect(t, api.origin);
  const args = { repo: 'Owner/Project', pr: 42 };
  const result = await call(client, 'get_blast_radius', args);
  assert.equal(result.isError, undefined);
  const { changed_symbols, downstream, ...metadata } = map;
  assert.deepEqual(payload(result), {
    repo: 'owner/project', pr: 42, ...metadata,
    symbols: changed_symbols.map((symbol, index) => ({
      ...symbol, callers: downstream[index].callers,
      endpoints_affected: downstream[index].endpoints_affected, crons_affected: downstream[index].crons_affected,
    })),
  });
  assert.deepEqual(api.requests, [
    'GET /repos', `GET /repos/${repoId}/pulls/by-number/42`, `GET /pulls/${prId}/blast`,
  ]);
  const missing = payload(await call(client, 'get_blast_radius', { ...args, pr: 43 }));
  assert.equal(missing.code, 'pr_not_found');
  assert.match(missing.message, /import it in DevDigest Studio/);
});

function blastMap(size, callerFile = 'src/http.ts') {
  const changed_symbols = Array.from({ length: size }, (_, index) => ({
    name: 'helper', kind: 'function', file: `src/helper-${index}.ts`,
  }));
  return {
    changed_symbols,
    downstream: changed_symbols.map(({ name, file }) => ({
      symbol: name, symbol_file: file,
      callers: [{ name: 'handler', file: callerFile, line: 23 }],
      endpoints_affected: ['GET /items'], crons_affected: ['0 8 * * *'],
    })),
    counts: { symbols: size, callers: size, endpoints: 1, crons: 1 },
    summary: `${size} modified symbols`, indexed_sha: commit, index_status: 'partial',
    degraded: true, reason: 'index_partial', pr_files_complete: true,
  };
}

test('blast radius pages whole groups and invalidates cursors when the map changes', async t => {
  let map = blastMap(30, `src/${'ü'.repeat(200)}.ts`);
  const api = await fakeApi(t, {
    'GET /repos': [{ id: repoId, full_name: 'owner/project' }],
    [`GET /repos/${repoId}/pulls/by-number/42`]: { id: prId },
    [`GET /pulls/${prId}/blast`]: ({ send }) => send(map),
  });
  const { client } = await connect(t, api.origin, { modern: true });
  const args = { repo: 'owner/project', pr: 42 };
  const files = [];
  let cursor;
  let firstCursor;
  do {
    const response = await call(client, 'get_blast_radius', { ...args, ...(cursor && { cursor }) });
    assert.ok(Buffer.byteLength(JSON.stringify(response)) <= 16 * 1024);
    const result = payload(response);
    assert.deepEqual(result.counts, map.counts);
    assert.equal(result.reason, 'index_partial');
    assert.ok(result.symbols.length > 0);
    files.push(...result.symbols.map(symbol => symbol.file));
    cursor = result.next_cursor;
    firstCursor ??= cursor;
  } while (cursor && files.length < 30);
  assert.ok(firstCursor);
  assert.equal(cursor, undefined);
  assert.deepEqual(files, map.changed_symbols.map(symbol => symbol.file));

  map = { ...map, indexed_sha: earlierCommit };
  assert.equal(payload(await call(client, 'get_blast_radius', { ...args, cursor: firstCursor })).code, 'invalid_input');

  map = blastMap(1, 'x'.repeat(9000));
  const oversized = payload(await call(client, 'get_blast_radius', args));
  assert.equal(oversized.code, 'result_too_large');
  assert.match(oversized.message, /Studio/);
});

test('review starts once, waits for findings and reads the same run in a new process', async t => {
  let polls = 0;
  let submitted;
  const api = await fakeApi(t, {
    'GET /agents': [{ id: agentId, name: 'General', description: 'Review bugs', model: 'gpt-5-mini', enabled: true,
      system_prompt: 'private-reviewer-prompt' }],
    'GET /repos': [{ id: repoId, full_name: 'owner/project' }],
    [`GET /repos/${repoId}/pulls/by-number/42`]: { id: prId },
    [`POST /pulls/${prId}/review`]: async ({ req, send }) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      submitted = JSON.parse(Buffer.concat(chunks).toString());
      send({ runs: [{ run_id: runId, agent_id: agentId }] });
    },
    [`GET /runs/${runId}/findings`]: ({ url, send }) => {
      if (++polls === 1) return send({ run_id: runId, status: 'running' });
      send(url.searchParams.has('finding_id') ? {
        ...completed, usage,
        findings: [{ ...finding, rationale: 'The save can race.', suggestion: 'Await save.' }],
      } : { ...completed, usage, trace: 'raw internal trace' });
    },
  });
  const first = await connect(t, api.origin);
  const agents = await call(first.client, 'list_agents');
  assert.equal(payload(agents).agents[0].id, agentId);
  assert.equal(payload(agents).agents[0].model, 'gpt-5-mini');
  assert.doesNotMatch(JSON.stringify(agents), /private-reviewer-prompt/);
  assert.deepEqual(payload(await call(first.client, 'run_agent_on_pr', runArgs)), { ...completed, usage });
  assert.deepEqual(submitted, { agentId });
  assert.equal(polls, 2);
  await first.client.close();
  const second = await connect(t, api.origin);
  assert.deepEqual(payload(await call(second.client, 'get_findings', { run_id: runId })), { ...completed, usage });
  const detailed = payload(await call(second.client, 'get_findings', {
    run_id: runId, finding_id: findingId,
  }));
  assert.equal(detailed.findings[0].rationale, 'The save can race.');
  assert.deepEqual(detailed.usage, usage);
  assert.equal(payload(await call(second.client, 'get_findings', {
    run_id: runId, finding_id: findingId, limit: 10,
  })).code, 'invalid_input');
  assert.equal(api.requests.filter(request => request.startsWith('POST ')).length, 1);
});

test('wait deadline preserves the acknowledged run and an ambiguous start is never retried', async t => {
  let startMode = 'slow';
  const api = await fakeApi(t, {
    'GET /repos': [{ id: repoId, full_name: 'owner/project' }],
    [`GET /repos/${repoId}/pulls/by-number/42`]: { id: prId },
    [`POST /pulls/${prId}/review`]: ({ req, send }) => {
      if (startMode === 'disconnect') return req.socket.destroy();
      if (startMode === 'missing') {
        return send({ error: { code: 'not_found', message: 'Agent not found' } }, 404);
      }
      send({ runs: [{ run_id: runId, agent_id: agentId }] });
    },
    [`GET /runs/${runId}/findings`]: { run_id: runId, status: 'running' },
  });
  const { client } = await connect(t, api.origin, { waitSeconds: '1' });
  const pending = payload(await call(client, 'run_agent_on_pr', runArgs));
  assert.equal(pending.run_id, runId);
  assert.equal(pending.status, 'running');
  assert.match(pending.message, /get_findings/);
  startMode = 'disconnect';
  const missingAck = payload(await call(client, 'run_agent_on_pr', runArgs));
  assert.equal(missingAck.code, 'start_unconfirmed');
  assert.match(missingAck.message, /run history/);
  startMode = 'missing';
  assert.match(payload(await call(client, 'run_agent_on_pr', runArgs)).message, /list_agents/);
  assert.equal(api.requests.filter(request => request.startsWith('POST ')).length, 3);
});

test('conventions stay scoped, preserve carried-forward citations, and paginate under the byte cap', async t => {
  const evidence = [{
    path: 'src/reviews/run.ts', start_line: 1, end_line: 2, snippet: 'private evidence',
    url: `https://github.com/owner/project/blob/${earlierCommit}/src/reviews/run.ts#L1-L2`,
  }];
  const findings = Array.from({ length: 21 }, (_, index) => ({
    id: `7e892338-7174-4627-9a62-${String(index).padStart(12, '0')}`,
    rule: `Rule ${index}. ` + '🧪'.repeat(500),
    decision: index === 20 ? 'pending' : 'accepted',
    scope: index === 19 ? 'src/other/**' : 'src/reviews/**',
    evidence,
  }));
  const api = await fakeApi(t, {
    'GET /repos': [{ id: repoId, full_name: 'owner/project' }],
    [`GET /repos/${repoId}/conventions`]: ({ url, send }) =>
      send({ repository: 'owner/project', successful: url.searchParams.get('branch') === 'missing'
        ? null : { commit }, findings }),
  });
  const { client } = await connect(t, api.origin);
  const filters = { repo: runArgs.repo, path: 'src/reviews/run.ts', limit: 50 };
  let cursor;
  const rules = [];
  do {
    const response = await call(client, 'get_conventions', { ...filters, ...(cursor && { cursor }) });
    assert.ok(Buffer.byteLength(JSON.stringify(response)) <= 16 * 1024);
    assert.doesNotMatch(JSON.stringify(response), /private evidence|\uFFFD/);
    const page = payload(response);
    assert.ok(page.shortened_fields.includes('/conventions/0/rule'));
    assert.equal(page.conventions[0].references[0].commit, earlierCommit);
    if (!cursor) {
      assert.equal(payload(await call(client, 'get_conventions',
        { ...filters, path: 'src/other', cursor: page.next_cursor })).code, 'invalid_input');
    }
    rules.push(...page.conventions.map(({ rule }) => rule.match(/^Rule (\d+)/)[1]));
    cursor = page.next_cursor;
  } while (cursor);
  assert.deepEqual(rules, Array.from({ length: 19 }, (_, index) => String(index)));
  assert.equal(payload(await call(client, 'get_conventions',
    { ...filters, branch: 'missing' })).scan_commit, null);
  assert.ok(api.requests.every(request => request.startsWith('GET ')));
});

test('only explicit loopback origins are allowed and redirects are ignored', async t => {
  for (const value of ['https://127.0.0.1', 'http://example.com', 'http://user@localhost',
    'http://127.0.0.1/path/..', 'http://127.0.0.1?x=2', 'http://127.0.0.1#fragment']) {
    assert.throws(() => localOrigin(value), /loopback/);
  }
  const api = await fakeApi(t, {
    'GET /agents': ({ send }) => send(null, 302, { location: '/unexpected' }),
  });
  const { client } = await connect(t, api.origin);
  assert.equal(payload(await call(client, 'list_agents')).code, 'upstream_error');
  assert.deepEqual(api.requests, ['GET /agents']);
});

test('cancelling one in-flight call stops its wait and keeps the other call independent', async t => {
  const nextRunId = '50ad6cc1-0a61-4833-9fd3-33a0491895ac';
  const cancelled = new AbortController();
  let startCount = 0;
  let cancelledRunReads = 0;
  let firstRead;
  const polling = new Promise(resolve => { firstRead = resolve; });
  const api = await fakeApi(t, {
    'GET /repos': [{ id: repoId, full_name: 'owner/project' }],
    [`GET /repos/${repoId}/pulls/by-number/42`]: { id: prId },
    [`POST /pulls/${prId}/review`]: ({ send }) =>
      send({ runs: [{ run_id: ++startCount === 1 ? runId : nextRunId, agent_id: agentId }] }),
    [`GET /runs/${runId}/findings`]: ({ send }) => {
      cancelledRunReads++;
      send({ run_id: runId, status: 'running' });
      firstRead();
    },
    [`GET /runs/${nextRunId}/findings`]: { ...completed, run_id: nextRunId },
  });
  const { client } = await connect(t, api.origin);
  const first = assert.rejects(call(client, 'run_agent_on_pr', runArgs, { signal: cancelled.signal }));
  await polling;
  const second = call(client, 'run_agent_on_pr', runArgs);
  cancelled.abort();
  await first;
  assert.equal(payload(await second).run_id, nextRunId);
  await new Promise(resolve => setTimeout(resolve, 3_150));
  assert.equal(cancelledRunReads, 1);
  assert.equal(startCount, 2);
  assert.ok(!api.requests.some(request => request.endsWith('/cancel')));
});

test('review result paging advances past the last emitted row after the byte cap', async t => {
  const rows = Array.from({ length: 20 }, (_, index) => ({
    ...finding,
    id: `a827a91c-dcf0-4764-8f71-${String(index).padStart(12, '0')}`,
    file: 'src/' + 'λ'.repeat(450) + '/review.ts',
    cursor: String(index + 1),
  }));
  const api = await fakeApi(t, {
    [`GET /runs/${runId}/findings`]: ({ url, send }) => {
      const start = Number(url.searchParams.get('cursor') ?? 0);
      send({ ...completed, usage, counts: { critical: 0, warning: 20, suggestion: 0 }, findings: rows.slice(start) });
    },
  });
  const { client } = await connect(t, api.origin);
  let cursor;
  const seen = [];
  do {
    const result = await call(client, 'get_findings', { run_id: runId, limit: 20, ...(cursor && { cursor }) });
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 16 * 1024);
    const page = payload(result);
    assert.deepEqual(page.counts, { critical: 0, warning: 20, suggestion: 0 });
    assert.deepEqual(page.usage, usage);
    assert.ok(page.findings.every(row => !Object.hasOwn(row, 'cursor')));
    seen.push(...page.findings.map(row => row.id));
    cursor = page.next_cursor;
  } while (cursor);
  assert.deepEqual(seen, rows.map(row => row.id));
});

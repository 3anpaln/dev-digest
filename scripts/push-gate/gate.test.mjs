import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { handleHook } from './codex-hook.mjs';
import { gate, status } from './gate.mjs';

const exec = promisify(execFile);
const gitExe = process.env.PUSH_GATE_GIT ?? (process.platform === 'win32' ? 'C:/Program Files/Git/cmd/git.exe' : '/usr/bin/git');
const dockerExe = process.env.PUSH_GATE_DOCKER ?? (process.platform === 'win32'
  ? 'C:/Program Files/Docker/Docker/resources/bin/docker.exe' : '/usr/bin/docker');
const image = process.env.PUSH_GATE_DOCKER_IMAGE;

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'devdigest-gate-test-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const repository = join(directory, 'src');
  const destination = join(directory, 'remote.git');
  await mkdir(repository);
  const git = async (args, cwd = repository) => (await exec(gitExe, args, { cwd })).stdout.trim();
  await git(['init', '-b', 'gate-test', '--template=']);
  await git(['init', '--bare', '--template=', destination]);
  const commit = async (message) => {
    await git(['add', '.']);
    await git(['-c', 'user.name=Gate Test', '-c', 'user.email=gate@example.invalid', 'commit', '-m', message]);
    return git(['rev-parse', 'HEAD']);
  };
  const remote = () => git(['for-each-ref', '--format=%(objectname)', 'refs/heads/gate-test'], destination);
  return { repository, destination, commit, remote, config: { repository, destination, profile: 'reviewer-core',
    image: image ?? 'sha256:' + '0'.repeat(64), docker: dockerExe, git: gitExe } };
}

const shell = (cwd, command) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd, tool_input: { command } });

test('Codex adapter rewrites the supported push and denies unsupported forms and missing configuration', async () => {
  const node = process.execPath;
  const repository = process.cwd();
  const config = async () => ({ node, repository, shell: process.platform === 'win32' ? 'powershell' : 'bash' });
  assert.deepEqual(await handleHook(shell(repository, 'git status'), config), {});
  const rewritten = await handleHook(shell(repository, 'git push origin HEAD'), config);
  assert.equal(rewritten.hookSpecificOutput.permissionDecision, 'allow');
  assert.match(rewritten.hookSpecificOutput.updatedInput.command, /push\.mjs/);
  for (const input of [shell(repository, 'git push origin other'), shell(repository, 'git push origin HEAD && git status'), null]) {
    assert.equal((await handleHook(input, config)).hookSpecificOutput.permissionDecision, 'deny');
  }
  assert.equal((await handleHook(shell(repository, 'git push origin HEAD'), async () => ({})))
    .hookSpecificOutput.permissionDecision, 'deny');
  const elsewhere = shell(repository, 'git push origin HEAD');
  elsewhere.tool_input.workdir = '..';
  assert.equal((await handleHook(elsewhere, config)).hookSpecificOutput.permissionDecision, 'deny');
});

test('the two profiles run only fixed checks on the captured commit and leave output private', async (t) => {
  const { repository, config, commit, remote } = await fixture(t);
  await writeFile(join(repository, 'check.txt'), 'committed');
  const tested = await commit('Initial candidate');
  await writeFile(join(repository, 'check.txt'), 'dirty');
  let running = 0;
  function runFor(checks, mutate = false) {
    return async (executable, args, options) => {
      if (executable !== dockerExe) {
        try { return (await exec(executable, args, options)).stdout; }
        catch (error) { t.diagnostic(String(error.stderr)); throw error; }
      }
      if (args[0] === 'run') {
        running++;
        assert.deepEqual(args.slice(-checks.length), checks);
        assert.ok(args.includes('--network=none'));
        assert.ok(args.includes('--read-only'));
        assert.equal(options.env.CANARY_SECRET, undefined);
        const mount = args.find((arg) => arg.startsWith('type=bind,src='));
        const snapshot = mount.slice('type=bind,src='.length, -',dst=/snapshot,readonly'.length);
        assert.equal(await readFile(join(snapshot, 'check.txt'), 'utf8'), mutate ? 'committed' : 'advanced');
        if (mutate) {
          await writeFile(join(repository, 'check.txt'), 'advanced');
          await commit('Advance the branch while the check is running');
        }
      }
      return 'CANARY_SECRET must not appear in responses';
    };
  }
  const first = await gate(config, { run: runFor(['reviewer-core'], true) });
  assert.deepEqual(first, { code: 0, message: status.pushed });
  assert.equal(await remote(), tested);
  const second = await gate({ ...config, profile: 'quick' }, { run: runFor(['reviewer-core', 'client', 'server']) });
  assert.deepEqual(second, { code: 0, message: status.pushed });
  const advanced = await remote();
  assert.notEqual(advanced, tested);
  assert.deepEqual(await gate({ ...config, profile: 'unknown' }), { code: 2, message: status.setup });
  assert.equal(running, 2);
  for (const infrastructureError of ['test failed', 'test start failed', 'test timed out']) {
    const removed = [];
    const result = await gate(config, { run: async (executable, args, options) => {
      if (executable !== dockerExe) return (await exec(executable, args, options)).stdout;
      if (args[0] === 'run') throw new Error(infrastructureError + ' CANARY_SECRET');
      removed.push(args[2]);
      return '';
    } });
    assert.deepEqual(result, { code: 2, message: status.check });
    assert.equal(removed.length, 1);
    assert.equal(await remote(), advanced);
  }
});

test('disposable Docker rehearsal passes both profiles and denies a failing check and a timeout', { skip: !image }, async (t) => {
  const { repository, config, commit, remote } = await fixture(t);
  const passing = `import { it, expect } from 'vitest';
import { networkInterfaces } from 'node:os';
import { existsSync, writeFileSync } from 'node:fs';
it('only receives the committed snapshot and isolated environment', () => {
  expect(Object.keys(networkInterfaces())).toEqual(['lo']);
  expect(process.env.PUSH_GATE_CANARY).toBeUndefined();
  expect(existsSync('/var/run/docker.sock')).toBe(false);
  expect(existsSync('/snapshot/reviewer-core/check.test.mjs')).toBe(true);
  expect(() => writeFileSync('/snapshot/new-file', 'no')).toThrow();
});`;
  for (const packageName of ['reviewer-core', 'client', 'server']) {
    await mkdir(join(repository, packageName));
    await writeFile(join(repository, packageName, 'check.test.mjs'), passing);
  }
  const verified = await commit('Hermetic checks');
  await writeFile(join(repository, 'reviewer-core/check.test.mjs'), 'this is a dirty working-tree edit');
  assert.deepEqual(await gate(config), { code: 0, message: status.pushed });
  assert.equal(await remote(), verified);
  assert.deepEqual(await gate({ ...config, profile: 'quick' }), { code: 0, message: status.pushed });
  await writeFile(join(repository, 'reviewer-core/check.test.mjs'), `import { it, expect } from 'vitest';
it('fails', () => expect(false).toBe(true));`);
  await commit('Failing candidate');
  assert.deepEqual(await gate(config), { code: 2, message: status.check });
  assert.equal(await remote(), verified);

  await writeFile(join(repository, 'reviewer-core/check.test.mjs'), `import { it } from 'vitest';
it('holds the test process', () => new Promise(() => {}), 60_000);`);
  await commit('Timed-out candidate');
  let container;
  const timedOut = await gate(config, { run: async (executable, args, options) => {
    if (executable === dockerExe && args[0] === 'run') {
      container = args[args.indexOf('--name') + 1];
      return (await exec(executable, args, { ...options, timeout: 3_000 })).stdout;
    }
    return (await exec(executable, args, options)).stdout;
  } });
  assert.deepEqual(timedOut, { code: 2, message: status.check });
  assert.equal(await remote(), verified);
  assert.ok(container);
  const listed = (await exec(dockerExe, ['ps', '-a', '--filter', `name=${container}`, '--format', '{{.Names}}'])).stdout.trim();
  assert.equal(listed, '');
});

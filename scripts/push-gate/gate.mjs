import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const profiles = new Map([
  ['reviewer-core', { timeout: 120_000, checks: ['reviewer-core'] }],
  ['quick', { timeout: 360_000, checks: ['reviewer-core', 'client', 'server'] }],
]);

export const status = {
  pushed: 'Checks passed and the verified revision was pushed.',
  setup: 'Push blocked. Configure a supported profile and trusted gate installation.',
  revision: 'Push blocked. Check the configured repository and current branch.',
  check: 'Push blocked. The offline test check failed or could not complete.',
  push: 'Push failed. Check the configured destination and branch status.',
  useGate: 'Push blocked. Use git push origin HEAD with the configured gate.',
};

const oid = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const branchRef = /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const imageDigest = /^sha256:[a-f0-9]{64}$/;

function validConfig(config) {
  return config && profiles.has(config.profile) && imageDigest.test(config.image)
    && typeof config.destination === 'string'
    && isAbsolute(config.destination)
    && [config.repository, config.git, config.docker].every((path) => typeof path === 'string' && isAbsolute(path))
    && !config.destination.includes('\0');
}

const bootstrap = `
  cp -R /snapshot/. /work/
  for package do
    test -d "/deps/$package/node_modules"
    ln -s "/deps/$package/node_modules" "/work/$package/node_modules"
    (
      cd "/work/$package"
      if [ "$package" = server ]; then
        node node_modules/vitest/vitest.mjs run --no-cache --exclude '**/*.it.test.ts'
      else
        node node_modules/vitest/vitest.mjs run --no-cache
      fi
    )
  done
`;

async function invoke(executable, args, options) {
  const result = await exec(executable, args, { ...options, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  return result.stdout;
}

export async function gate(config, { run = invoke, temp = () => mkdtemp(join(tmpdir(), 'devdigest-push-')) } = {}) {
  if (!validConfig(config)) return { code: 2, message: status.setup };
  const configProfile = profiles.get(config.profile);
  const env = { PATH: dirname(config.git), GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_PROTOCOL_FROM_USER: '0' };
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot;
  const git = (args, extra = {}) => run(config.git, args, { cwd: config.repository, env, timeout: 30_000, ...extra });
  let stage = 'revision';
  let scratch;
  try {
    scratch = await temp();
    env.GIT_CONFIG_GLOBAL = join(scratch, 'empty.gitconfig');
    await writeFile(env.GIT_CONFIG_GLOBAL, '');
    const ref = (await git(['symbolic-ref', '--quiet', 'HEAD'])).trim();
    if (!branchRef.test(ref)) return { code: 2, message: status.revision };
    const commit = (await git(['rev-parse', '--verify', `${ref}^{commit}`])).trim();
    if (!oid.test(commit)) return { code: 2, message: status.revision };

    const sender = join(scratch, 'sender.git');
    const snapshot = join(scratch, 'snapshot');
    // A fresh clone avoids inheriting the tested repository's local checkout filters and hooks.
    await git(['-c', 'protocol.file.allow=always', 'clone', '--bare', '--no-local', '--template=', '--', '.', sender]);
    await git(['-c', 'protocol.file.allow=always', 'clone', '--no-checkout', '--no-local', '--template=', '--', sender, snapshot]);
    await git(['-c', 'core.autocrlf=false', 'checkout', '--detach', commit], { cwd: snapshot });
    const checkedOut = (await git(['rev-parse', '--verify', 'HEAD'], { cwd: snapshot })).trim();
    if (checkedOut !== commit) return { code: 2, message: status.revision };
    await rm(join(snapshot, '.git'), { recursive: true });

    stage = 'check';
    const container = 'devdigest-push-' + randomUUID();
    const docker = (args, timeout) => run(config.docker, args, { cwd: scratch, env: {
      PATH: dirname(config.docker), ...(env.SystemRoot ? { SystemRoot: env.SystemRoot } : {}),
    }, timeout });
    try {
      await docker(['run', '--pull=never', '--name', container, '--network=none', '--read-only', '--cap-drop=ALL',
        '--security-opt=no-new-privileges', '--user=1000:1000', '--pids-limit=256', '--memory=4g', '--init',
        '--mount', `type=bind,src=${snapshot},dst=/snapshot,readonly`, '--tmpfs', '/work:rw,exec,mode=1777',
        '--tmpfs', '/tmp:rw,exec,mode=1777', '--env', 'HOME=/tmp', '--env', 'CI=1', '--entrypoint', '/bin/sh',
        config.image, '-ec', bootstrap, 'push-gate', ...configProfile.checks], configProfile.timeout);
    } finally {
      // Removing the named container also stops descendants after the CLI process times out.
      try { await docker(['rm', '--force', container], 15_000); } catch (error) {
        if (!String(error.stderr ?? '').includes('No such container')) throw error;
      }
    }

    stage = 'push';
    await git(['-c', 'protocol.file.allow=always', 'push', '--porcelain', '--', config.destination, `${commit}:${ref}`], { cwd: sender });
    return { code: 0, message: status.pushed };
  } catch {
    return { code: 2, message: status[stage] };
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

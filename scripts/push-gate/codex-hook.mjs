import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { status } from './gate.mjs';

const installation = dirname(fileURLToPath(import.meta.url));
export const readConfig = async () => JSON.parse(await readFile(new URL('./gate-config.json', import.meta.url), 'utf8'));

const decision = (permissionDecision, fields) => ({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, ...fields },
});
const deny = (message) => decision('deny', { permissionDecisionReason: message });
const quotablePath = (value) => typeof value === 'string' && isAbsolute(value) && /^[A-Za-z0-9_. :/\\-]+$/.test(value);

export async function handleHook(input, config = readConfig) {
  if (input?.hook_event_name !== 'PreToolUse' || input.tool_name !== 'Bash' || typeof input.tool_input?.command !== 'string') {
    return deny(status.setup);
  }
  const command = input.tool_input.command.trim();
  if (!/^git\s+push\b/i.test(command)) return {};
  if (command !== 'git push origin HEAD') return deny(status.useGate);
  try {
    const { node, repository, shell } = await config();
    const workdir = input.tool_input.workdir ?? input.cwd;
    if (!quotablePath(node) || !quotablePath(installation) || !quotablePath(repository)
      || !['powershell', 'bash'].includes(shell) || typeof input.cwd !== 'string' || typeof workdir !== 'string'
      || resolve(input.cwd, workdir) !== resolve(repository)) return deny(status.setup);
    const runner = resolve(installation, 'push.mjs');
    return decision('allow', { updatedInput: { ...input.tool_input,
      command: `${shell === 'powershell' ? '& ' : ''}"${node}" "${runner}"` } });
  } catch {
    return deny(status.setup);
  }
}

async function main() {
  try {
    let json = '';
    for await (const chunk of process.stdin) {
      json += chunk;
      if (json.length > 64 * 1024) throw new Error('oversized hook input');
    }
    console.log(JSON.stringify(await handleHook(JSON.parse(json))));
  } catch {
    console.log(JSON.stringify(deny(status.setup)));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

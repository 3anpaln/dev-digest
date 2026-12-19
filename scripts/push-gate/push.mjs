import { readConfig } from './codex-hook.mjs';
import { gate, status } from './gate.mjs';

try {
  if (process.argv.length !== 2) throw new Error('Unexpected parameters');
  const result = await gate(await readConfig());
  console.log(result.message);
  process.exitCode = result.code;
} catch {
  console.log(status.setup);
  process.exitCode = 2;
}

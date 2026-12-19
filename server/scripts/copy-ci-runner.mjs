import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.resolve(serverRoot, '../agent-runner/dist');
const destination = path.resolve(serverRoot, 'dist/modules/ci/runner');
await mkdir(destination, { recursive: true });
await cp(source, destination, { recursive: true, force: true });

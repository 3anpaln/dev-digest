import { MockSecretsProvider } from '../../src/adapters/mocks.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/platform/config.js';

const config = loadConfig();
if (config.nodeEnv !== 'test') throw new Error('The seeded browser API requires NODE_ENV=test.');
const app = await buildApp({ config, overrides: { secrets: new MockSecretsProvider() } });
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { void app.close(); });
}
await app.listen({ port: config.apiPort, host: '127.0.0.1' });

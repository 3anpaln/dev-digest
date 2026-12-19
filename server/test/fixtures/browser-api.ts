import type { StructuredRequest } from '@devdigest/shared';
import { MockLLMProvider, MockSecretsProvider } from '../../src/adapters/mocks.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/platform/config.js';

const config = loadConfig();
if (config.nodeEnv !== 'test') throw new Error('The seeded browser API requires NODE_ENV=test.');
const gate = Promise.withResolvers<void>();
const model = { id: 'deepseek/deepseek-v4-flash', provider: 'openrouter', contextLength: 128_000,
  pricing: { promptPerM: 1, completionPerM: 1 }, structuredOutput: true } as const;
class BrowserEvalProvider extends MockLLMProvider {
  override async completeStructured<T>(request: StructuredRequest<T>) {
    await gate.promise;
    return super.completeStructured(request);
  }
}
const llm = new BrowserEvalProvider('openrouter', {
  models: [model], structured: { verdict: 'approve', score: 100, summary: 'Fixture review.', findings: [] },
});
const app = await buildApp({ config, overrides: { secrets: new MockSecretsProvider(), llm: { openrouter: llm } } });
app.post('/__e2e/evals/release', async () => {
  gate.resolve();
  return { released: true };
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { gate.resolve(); void app.close(); });
}
await app.listen({ port: config.apiPort, host: '127.0.0.1' });

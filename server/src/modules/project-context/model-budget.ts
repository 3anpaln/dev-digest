import { PROJECT_CONTEXT_OUTPUT_TOKENS } from '@devdigest/reviewer-core';
import type { AvailableModel, ModelProvider } from './ports.js';

interface ModelCatalog {
  expires: number;
  result: Promise<AvailableModel[]>;
}

function positive(value: number | null | undefined): number | undefined {
  return value && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export class ProjectContextModelBudgets {
  private readonly catalogs = new Map<ModelProvider, ModelCatalog>();

  constructor(
    private readonly listModels: (provider: ModelProvider) => Promise<AvailableModel[]>,
    private readonly fallback: (provider: ModelProvider, model: string) => AvailableModel | undefined,
  ) {}

  async limits(provider: ModelProvider | undefined, model: string | undefined) {
    const configured = provider && model ? this.fallback(provider, model) : undefined;
    const live = provider && model && !configured ? await this.model(provider, model) : undefined;
    const info = configured ?? live;
    const outputTokens = Math.min(PROJECT_CONTEXT_OUTPUT_TOKENS, positive(info?.maxOutputTokens) ?? Infinity);
    const contextLength = positive(info?.contextLength);
    const inputLimitByWindow = contextLength !== undefined ? Math.max(0, contextLength - outputTokens) : Infinity;
    const limit = Math.min(positive(info?.inputLimit) ?? Infinity, inputLimitByWindow);
    const inputLimit = Number.isFinite(limit) ? limit : null;
    return {
      outputTokens,
      inputLimit,
      advisoryThreshold: inputLimit === null ? null : Math.min(8_000, Math.floor(inputLimit / 10)),
    };
  }

  clear() {
    this.catalogs.clear();
  }

  private async model(provider: ModelProvider, id: string) {
    let catalog = this.catalogs.get(provider);
    if (!catalog || catalog.expires < Date.now()) {
      const refresh: ModelCatalog = { expires: Infinity, result: this.listModels(provider) };
      refresh.result = refresh.result.then(
        (models) => {
          refresh.expires = Date.now() + (models.length ? 300_000 : 10_000);
          return models;
        },
        () => {
          refresh.expires = Date.now() + 10_000;
          return [];
        },
      );
      catalog = refresh;
      this.catalogs.set(provider, catalog);
    }
    return (await catalog.result).find((model) => model.id === id);
  }
}

import {
  AttemptCosts, checkJsonSchemaInput, jsonSchemaInput, ReviewOpenAIClient, structuredInputText,
} from '@devdigest/reviewer-core';
import type {
  LLMProvider,
  ModelInfo,
  CompletionRequest,
  CompletionResult,
  StructuredRequest,
  StructuredResult,
} from '@devdigest/shared';
import { withRetry, withTimeout } from '../../platform/resilience.js';
import { parseWithRepair } from '../../platform/structured.js';
import { estimateCost } from './pricing.js';
import { ExternalServiceError, ResponseTokenLimitError } from '../../platform/errors.js';

const DEFAULT_TIMEOUT = 60_000;
const EMBED_MODEL = 'text-embedding-3-small';

// /models lists IDs without context limits. See the per-model OpenAI API references.
const MODEL_LIMITS = new Map<string, Pick<ModelInfo, 'contextLength' | 'maxOutputTokens'>>([
  ['gpt-4o', { contextLength: 128_000, maxOutputTokens: 16_384 }],
  ['gpt-4o-mini', { contextLength: 128_000, maxOutputTokens: 16_384 }],
  ['gpt-4.1', { contextLength: 1_047_576, maxOutputTokens: 32_768 }],
  ['gpt-4.1-mini', { contextLength: 1_047_576, maxOutputTokens: 32_768 }],
  ['gpt-5', { contextLength: 400_000, maxOutputTokens: 128_000 }],
  ['gpt-5.1', { contextLength: 400_000, maxOutputTokens: 128_000 }],
  ['gpt-5.4', { contextLength: 1_050_000, maxOutputTokens: 128_000 }],
  ['gpt-5.4-mini', { contextLength: 400_000, maxOutputTokens: 128_000 }],
  ['gpt-5.4-nano', { contextLength: 400_000, maxOutputTokens: 128_000 }],
  ['gpt-5.5', { contextLength: 1_050_000, maxOutputTokens: 128_000 }],
]);

export function openAIModelLimits(model: string) {
  // The earliest GPT-4o snapshot has a smaller output limit.
  if (model === 'gpt-4o-2024-05-13') return { contextLength: 128_000, maxOutputTokens: 4_096 };
  return MODEL_LIMITS.get(model.replace(/-\d{4}-\d{2}-\d{2}$/, ''));
}

/**
 * GPT-5 and the o-series reasoning models reject a custom `temperature` (only
 * the default is allowed) and use `max_completion_tokens` instead of
 * `max_tokens`. Detect them so we can omit/remap those params.
 */
function isReasoningModel(model: string): boolean {
  return /^(gpt-5|o1|o3|o4)/.test(model);
}

/** Build the temperature + token-cap params appropriate for the given model. */
function tuningParams(
  model: string,
  temperature: number | undefined,
  maxTokens: number | undefined,
): Record<string, number> {
  if (isReasoningModel(model)) {
    return maxTokens ? { max_completion_tokens: maxTokens } : {};
  }
  const p: Record<string, number> = { temperature: temperature ?? 0 };
  if (maxTokens) p.max_tokens = maxTokens;
  return p;
}

/**
 * OpenAI LLMProvider.
 * - listModels: dynamic via GET /models (not hardcoded).
 * - completeStructured: response_format json_schema + Zod validate + reprompt.
 * - embed: text-embedding-3-small (1536 dims).
 */
export class OpenAIProvider implements LLMProvider {
  readonly id = 'openai' as const;
  private client: ReviewOpenAIClient;

  constructor(apiKey: string, fetch?: NonNullable<ConstructorParameters<typeof ReviewOpenAIClient>[0]>['fetch']) {
    this.client = new ReviewOpenAIClient({ apiKey, fetch });
  }

  async listModels(): Promise<ModelInfo[]> {
    return withRetry(async () => {
      const res = await this.client.models.list();
      return res.data
        .filter((m) => m.id.startsWith('gpt') || m.id.includes('o1') || m.id.includes('o3'))
        .map((m) => ({ id: m.id, provider: 'openai' as const, created: m.created, ...openAIModelLimits(m.id) }));
    });
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    return withRetry(() =>
      withTimeout(this.doComplete(req), req.timeoutMs ?? DEFAULT_TIMEOUT),
    );
  }

  private async doComplete(req: CompletionRequest): Promise<CompletionResult> {
    const res = await this.client.chat.completions.create({
      model: req.model,
      messages: req.messages,
      ...tuningParams(req.model, req.temperature ?? 0.2, req.maxTokens),
    });
    const text = res.choices?.[0]?.message?.content ?? '';
    const tokensIn = res.usage?.prompt_tokens ?? 0;
    const tokensOut = res.usage?.completion_tokens ?? 0;
    return {
      text,
      model: req.model,
      tokensIn,
      tokensOut,
      costUsd: estimateCost(req.model, tokensIn, tokensOut),
    };
  }

  async completeStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const maxRetries = req.maxRetries ?? 2;
    const messages = [...req.messages];
    const prompt = jsonSchemaInput(req, messages);
    let tokensIn = 0;
    let tokensOut = 0;
    let lastRaw = '';
    const costs = new AttemptCosts(
      req.model, estimateCost, req.onAttemptCost, req.checkCancelled, req.onAttemptDispatch, req.onAttemptUsage,
    );
    const options = {
      timeout: req.timeoutMs ?? DEFAULT_TIMEOUT,
      maxRetries: req.transportRetries,
      beforeAttempt: (retryCount: number | undefined, body: unknown) => costs.beforeAttempt(retryCount, () => {
        if (req.checkSerializedInput) req.checkSerializedInput(typeof body === 'string' ? body : '');
        req.checkInputBudget?.(structuredInputText(prompt.messages, prompt.response_format));
      }),
    };

    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      const res = await withRetry(() =>
        withTimeout(
          this.client.chat.completions.create({
            model: req.model,
            ...prompt,
            ...tuningParams(req.model, req.temperature, req.maxTokens),
          }, options),
          options.timeout,
        ).catch(costs.failed),
        { retries: req.transportRetries, onRetry: () => costs.retry('transport') },
      );
      lastRaw = res.choices?.[0]?.message?.content ?? '';
      tokensIn += res.usage?.prompt_tokens ?? 0;
      tokensOut += res.usage?.completion_tokens ?? 0;

      const truncated = res.choices?.[0]?.finish_reason === 'length';
      const parsed = parseWithRepair(req.schema, lastRaw);
      costs.response(
        (res.usage as { cost?: number } | null)?.cost,
        truncated ? 'output_limit' : parsed.ok ? 'succeeded' : 'invalid_output',
        res.usage?.prompt_tokens, res.usage?.completion_tokens,
      );
      if (req.rejectTruncated && truncated) throw new ResponseTokenLimitError();
      if (parsed.ok) {
        return {
          data: parsed.data,
          model: req.model,
          tokensIn,
          tokensOut,
          costUsd: costs.total,
          raw: lastRaw,
          attempts: attempt,
        };
      }
      // reprompt-on-error
      costs.retry('structured_output');
      messages.push({ role: 'assistant', content: lastRaw });
      messages.push({ role: 'user', content: parsed.repromptMessage });
    }

    throw new ExternalServiceError('OpenAI structured output failed schema validation');
  }

  checkStructuredInput = checkJsonSchemaInput;

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    return withRetry(async () => {
      const res = await withTimeout(
        this.client.embeddings.create({ model: EMBED_MODEL, input: texts }),
        DEFAULT_TIMEOUT,
      );
      return res.data.map((d) => d.embedding);
    });
  }
}

import OpenAI, { type ClientOptions } from 'openai';
import { AttemptCosts } from './attempt-costs.js';
import type {
  LLMProvider,
  ModelInfo,
  CompletionRequest,
  CompletionResult,
  StructuredRequest,
  StructuredResult,
} from '@devdigest/shared';
import { toJsonSchema, parseWithRepair, structuredInputText } from './structured.js';

/** An SDK transport retry means the prior attempt's charge is unknown. */
export class ReviewOpenAIClient extends OpenAI {
  override buildRequest(
    options: Parameters<OpenAI['buildRequest']>[0] & { beforeAttempt?: (retryCount: number | undefined, body: unknown) => void },
    props?: { retryCount?: number },
  ) {
    const request = super.buildRequest(options, props);
    options.beforeAttempt?.(props?.retryCount, request.req.body);
    return request;
  }
}

/** OpenAI-compatible message and schema input, shared by planning and dispatch. */
export function jsonSchemaInput<T>(req: StructuredRequest<T>, messages = req.messages) {
  return {
    messages,
    response_format: {
      type: 'json_schema' as const,
      json_schema: { name: req.schemaName, schema: toJsonSchema(req.schema, req.schemaName).schema, strict: true },
    },
  };
}

export function checkJsonSchemaInput<T>(req: StructuredRequest<T>): void {
  if (!req.checkInputBudget) return;
  req.checkInputBudget(jsonSchemaInputText(req));
}

export function jsonSchemaInputText<T>(req: StructuredRequest<T>): string {
  const prompt = jsonSchemaInput(req);
  return structuredInputText(prompt.messages, prompt.response_format);
}

/**
 * The single OpenAI-compatible structured provider, owned by the engine because
 * BOTH consumers need it: the CI runner (the GitHub Action runs reviewer-core
 * directly) and the studio server's openrouter path. Centralizing it here means
 * session grouping, the no-choices guard, request timeouts, and the
 * parse-with-repair loop live in ONE place instead of being duplicated.
 *
 * OpenRouter is OpenAI-compatible, so we drive it with the OpenAI SDK pointed at
 * its baseURL. Only completeStructured is needed by reviewPullRequest; the rest
 * are stubs. Cost attribution is INJECTED (`estimateCost`) so the engine stays
 * free of a pricing table — the server passes its own, the runner passes none.
 */

const NOT_SUPPORTED = 'OpenRouterProvider only implements completeStructured';
const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

export interface OpenRouterProviderOptions {
  /** Trusted transport injection for tests. Requests still target OpenRouter. */
  fetch?: ClientOptions['fetch'];
  /** Provider id for traces/gating (default 'openrouter'). */
  id?: 'openai' | 'openrouter';
  /** Per-request timeout (ms) — the SDK retries on timeout/5xx/429 with backoff. */
  timeoutMs?: number;
  maxRetries?: number;
  /** Injected cost estimator; returns USD or null when the model is unknown. */
  estimateCost?: (model: string, tokensIn: number, tokensOut: number) => number | null;
}

export class OpenRouterProvider implements LLMProvider {
  readonly id: 'openai' | 'openrouter';
  private client: OpenAI;
  private apiKey: string;
  private estimateCost?: OpenRouterProviderOptions['estimateCost'];

  constructor(apiKey: string, opts: OpenRouterProviderOptions = {}) {
    this.id = opts.id ?? 'openrouter';
    this.apiKey = apiKey;
    this.estimateCost = opts.estimateCost;
    this.client = new ReviewOpenAIClient({
      apiKey,
      // Pin the credentialed endpoint, including when OPENAI_BASE_URL is set.
      baseURL: OPENROUTER_BASE_URL,
      fetch: opts.fetch,
      timeout: opts.timeoutMs ?? 90_000,
      maxRetries: opts.maxRetries ?? 2,
    });
  }

  async completeStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const maxRetries = req.maxRetries ?? 2;
    const messages = [...req.messages];
    const prompt = jsonSchemaInput(req, messages);
    let tokensIn = 0;
    let tokensOut = 0;
    const costs = new AttemptCosts(
      req.model, this.estimateCost, req.onAttemptCost, req.checkCancelled, req.onAttemptDispatch, req.onAttemptUsage,
    );
    const options = {
      timeout: req.timeoutMs ?? this.client.timeout,
      maxRetries: req.transportRetries,
      beforeAttempt: (retryCount: number | undefined, body: unknown) => costs.beforeAttempt(retryCount, () => {
        if (req.checkSerializedInput) req.checkSerializedInput(typeof body === 'string' ? body : '');
        req.checkInputBudget?.(structuredInputText(prompt.messages, prompt.response_format));
      }),
    };
    let lastRaw = '';

    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      const res = await this.client.chat.completions.create({
        model: req.model,
        ...prompt,
        temperature: req.temperature ?? 0,
        ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
        // OpenRouter session grouping — extra body field (spread is exempt from
        // excess-property checks). Only sent when talking to OpenRouter.
        ...(this.id === 'openrouter' && req.sessionId ? { session_id: req.sessionId } : {}),
        // OpenRouter usage accounting — ask it to return the REAL generation
        // cost (USD) in `usage.cost`, instead of estimating from a price book.
        ...(this.id === 'openrouter' ? { usage: { include: true } } : {}),
      }, options).catch(costs.failed);

      // OpenRouter can return HTTP 200 with no `choices` (an upstream provider
      // error / moderation / free-tier limit in the body) — surface it.
      const choice = res.choices?.[0];
      if (!choice) {
        costs.response(
          (res.usage as { cost?: number } | null)?.cost, 'provider_error',
          res.usage?.prompt_tokens, res.usage?.completion_tokens,
        );
        throw new Error(`OpenRouter returned no choices for ${req.schemaName}`);
      }
      lastRaw = choice.message?.content ?? '';
      tokensIn += res.usage?.prompt_tokens ?? 0;
      tokensOut += res.usage?.completion_tokens ?? 0;
      const truncated = choice?.finish_reason === 'length';
      const parsed = parseWithRepair(req.schema, lastRaw);
      costs.response(
        (res.usage as { cost?: number } | null)?.cost,
        truncated ? 'output_limit' : parsed.ok ? 'succeeded' : 'invalid_output',
        res.usage?.prompt_tokens, res.usage?.completion_tokens,
      );
      if (req.rejectTruncated && truncated) throw new Error('Structured output exceeded its token limit');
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
      costs.retry('structured_output');
      messages.push({ role: 'assistant', content: lastRaw });
      messages.push({ role: 'user', content: parsed.repromptMessage });
    }
    throw new Error(`OpenRouter structured output failed schema validation for ${req.schemaName}`);
  }

  checkStructuredInput = checkJsonSchemaInput;

  /**
   * List models with pricing from the OpenRouter `/models` endpoint (the OpenAI
   * SDK's models.list strips the `pricing` field, so we fetch raw). Prices are
   * converted from per-token to USD per 1M tokens; cheapest output first.
   */
  async listModels(): Promise<ModelInfo[]> {
    const res = await fetch(`${OPENROUTER_BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
    });
    if (!res.ok) throw new Error(`OpenRouter /models returned ${res.status}`);
    const json = (await res.json()) as {
      data?: Array<{
        id: string;
        name?: string;
        context_length?: number;
        top_provider?: { context_length?: number; max_completion_tokens?: number };
        pricing?: { prompt?: string; completion?: string };
        supported_parameters?: string[];
      }>;
    };
    const models: ModelInfo[] = (json.data ?? []).map((m) => {
      const prompt = Number(m.pricing?.prompt);
      const completion = Number(m.pricing?.completion);
      // OpenRouter uses -1 as a sentinel for variable-priced router pseudo-models
      // (openrouter/auto etc.) — treat negatives as "unknown" so they don't show
      // as $-1000000 and don't sort to the top of the cheapest list.
      const pricing =
        Number.isFinite(prompt) && Number.isFinite(completion) && prompt >= 0 && completion >= 0
          ? { promptPerM: prompt * 1_000_000, completionPerM: completion * 1_000_000 }
          : null;
      return {
        id: m.id,
        provider: 'openrouter' as const,
        label: m.name ?? null,
        pricing,
        contextLength: positiveTokenLimit(m.top_provider?.context_length) ?? positiveTokenLimit(m.context_length),
        maxOutputTokens: positiveTokenLimit(m.top_provider?.max_completion_tokens),
        ...(m.supported_parameters && { structuredOutput: m.supported_parameters.includes('structured_outputs') }),
      };
    });
    return models.sort(
      (a, b) => (a.pricing?.completionPerM ?? Infinity) - (b.pricing?.completionPerM ?? Infinity),
    );
  }
  async complete(_req: CompletionRequest): Promise<CompletionResult> {
    throw new Error(NOT_SUPPORTED);
  }
  async embed(_texts: string[]): Promise<number[][]> {
    throw new Error(NOT_SUPPORTED);
  }
}

function positiveTokenLimit(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

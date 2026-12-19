import Anthropic from '@anthropic-ai/sdk';
import { AttemptCosts, structuredInputText } from '@devdigest/reviewer-core';
import type {
  LLMProvider,
  ModelInfo,
  CompletionRequest,
  CompletionResult,
  StructuredRequest,
  StructuredResult,
  ChatMessage,
} from '@devdigest/shared';
import { withRetry, withTimeout } from '../../platform/resilience.js';
import { toJsonSchema, parseWithRepair } from '../../platform/structured.js';
import { estimateCost } from './pricing.js';
import { ExternalServiceError, ResponseTokenLimitError } from '../../platform/errors.js';

class ReviewAnthropicClient extends Anthropic {
  override buildRequest(
    options: Parameters<Anthropic['buildRequest']>[0] & { beforeAttempt?: (retryCount: number | undefined, body: unknown) => void },
    props?: { retryCount?: number },
  ) {
    const request = super.buildRequest(options, props);
    options.beforeAttempt?.(props?.retryCount, request.req.body);
    return request;
  }
}

const DEFAULT_TIMEOUT = 60_000;
const DEFAULT_MAX_TOKENS = 4096;

/** Anthropic has no embeddings API; embeddings come from the OpenAI Embedder. */
function splitSystem(messages: ChatMessage[]): {
  system: string;
  rest: Anthropic.MessageParam[];
} {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const rest = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
  return { system, rest };
}

function structuredInput<T>(req: StructuredRequest<T>) {
  const { system, rest } = splitSystem(req.messages);
  const toolName = req.schemaName.replace(/[^a-zA-Z0-9_-]/g, '_');
  return {
    system: system || undefined,
    messages: rest,
    tools: [{
      name: toolName,
      description: `Return the result as ${req.schemaName}.`,
      input_schema: toJsonSchema(req.schema, req.schemaName).schema as Anthropic.Tool.InputSchema,
    }],
    tool_choice: { type: 'tool' as const, name: toolName },
  };
}

function inputText(prompt: ReturnType<typeof structuredInput>): string {
  const { system, messages, tools, tool_choice } = prompt;
  return structuredInputText(
    system ? [{ role: 'system', content: system }, ...messages] : messages,
    { tools, tool_choice },
  );
}

export function anthropicInputText<T>(req: StructuredRequest<T>): string {
  return inputText(structuredInput(req));
}

/**
 * Anthropic LLMProvider.
 * - listModels: dynamic via GET /models.
 * - completeStructured: FORCED tool-use (single tool, input_schema = our JSON
 *   schema, tool_choice forces it), parse tool_use.input, Zod validate + reprompt.
 * - embed: NOT supported (throws) — use the OpenAI Embedder for vectors.
 */
export class AnthropicProvider implements LLMProvider {
  readonly id = 'anthropic' as const;
  private client: Anthropic;

  constructor(apiKey: string, fetch?: NonNullable<ConstructorParameters<typeof Anthropic>[0]>['fetch']) {
    this.client = new ReviewAnthropicClient({ apiKey, fetch });
  }

  async listModels(): Promise<ModelInfo[]> {
    return withRetry(async () => {
      // SDK 0.33 exposes models.list()
      const res = await this.client.models.list();
      return res.data.map((m) => ({
        id: m.id,
        provider: 'anthropic' as const,
        label: m.display_name,
        ...modelLimits(m),
      }));
    });
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    return withRetry(() => withTimeout(this.doComplete(req), req.timeoutMs ?? DEFAULT_TIMEOUT));
  }

  private async doComplete(req: CompletionRequest): Promise<CompletionResult> {
    const { system, rest } = splitSystem(req.messages);
    const res = await this.client.messages.create({
      model: req.model,
      system: system || undefined,
      messages: rest,
      max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
      temperature: req.temperature ?? 0.2,
    });
    const text = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
    const tokensIn = res.usage.input_tokens;
    const tokensOut = res.usage.output_tokens;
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
    const prompt = structuredInput(req);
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
        req.checkInputBudget?.(inputText(prompt));
      }),
    };

    for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
      const res = await withRetry(() =>
        withTimeout(
          this.client.messages.create({
            model: req.model,
            ...prompt,
            max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
            temperature: req.temperature ?? 0,
          }, options),
          options.timeout,
        ).catch(costs.failed),
        { retries: req.transportRetries, onRetry: () => costs.retry('transport') },
      );
      const usage = res.usage;
      if (usage == null) {
        console.warn('Anthropic structured response is missing usage metadata', {
          model: req.model,
          attempt,
        });
      }
      tokensIn += usage?.input_tokens ?? 0;
      tokensOut += usage?.output_tokens ?? 0;

      const toolUse = res.content.find(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
      );
      lastRaw = toolUse ? JSON.stringify(toolUse.input) : '';

      const truncated = res.stop_reason === 'max_tokens';
      const parsed = parseWithRepair(req.schema, lastRaw);
      costs.response(
        (usage as { cost?: number } | null)?.cost,
        truncated ? 'output_limit' : parsed.ok ? 'succeeded' : 'invalid_output',
        usage?.input_tokens, usage?.output_tokens,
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
      costs.retry('structured_output');
      prompt.messages.push({ role: 'assistant', content: res.content });
      prompt.messages.push({
        role: 'user',
        content: parsed.repromptMessage,
      });
    }

    throw new ExternalServiceError('Anthropic structured output failed schema validation');
  }

  checkStructuredInput<T>(req: StructuredRequest<T>): void {
    req.checkInputBudget?.(anthropicInputText(req));
  }

  async embed(): Promise<number[][]> {
    throw new ExternalServiceError(
      'Anthropic does not provide embeddings; use the OpenAI Embedder.',
    );
  }
}

function modelLimits(model: object): Pick<ModelInfo, 'contextLength' | 'maxOutputTokens'> {
  // The SDK predates these Models API fields. They may be absent on older deployments.
  const { max_input_tokens: input, max_tokens: output } = model as {
    max_input_tokens?: number;
    max_tokens?: number;
  };
  return {
    contextLength: typeof input === 'number' && Number.isInteger(input) && input > 0 ? input : null,
    maxOutputTokens: typeof output === 'number' && Number.isInteger(output) && output > 0 ? output : null,
  };
}

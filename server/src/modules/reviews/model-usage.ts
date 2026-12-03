import type { ModelAttemptUsage } from '@devdigest/shared';
import { z } from 'zod';

const count = z.number().int().nonnegative();
const usd = z.number().finite().nonnegative();
const UsageStage = z.object({
  model: z.string().max(200).optional(),
  requests: count.optional(),
  outcome: z.enum(['succeeded', 'failed', 'cached']),
  tokens_in: count.optional(),
  tokens_out: count.optional(),
  tokens_partial: z.boolean().optional(),
  costs: z.object({ provider_usd: usd, estimated_usd: usd, unknown_requests: count.optional() }),
  retries: z.object({ structured_output: count, transport: count }).optional(),
  last_attempt: z.enum(['succeeded', 'invalid_output', 'output_limit', 'provider_error', 'transport_error']).optional(),
  usage_id: z.string().uuid().optional(),
});

export type UsageStage = z.infer<typeof UsageStage>;
export const ReviewUsage = z.object({
  intent: UsageStage.optional(), review: UsageStage.optional(), partial: z.boolean(),
});
export type ReviewUsage = z.infer<typeof ReviewUsage>;

export class UsageCollector {
  private stage: UsageStage & {
    requests: number;
    costs: UsageStage['costs'] & { unknown_requests: number };
    retries: NonNullable<UsageStage['retries']>;
  };

  constructor(model: string) {
    this.stage = {
      model: model.slice(0, 200), requests: 0, outcome: 'failed',
      costs: { provider_usd: 0, estimated_usd: 0, unknown_requests: 0 },
      retries: { structured_output: 0, transport: 0 },
    };
  }

  record = (attempt: ModelAttemptUsage): void => {
    const stage = this.stage;
    stage.requests++;
    stage.last_attempt = attempt.outcome;
    if (attempt.retryReason) stage.retries[attempt.retryReason]++;
    if (attempt.tokensIn !== undefined) stage.tokens_in = (stage.tokens_in ?? 0) + attempt.tokensIn;
    if (attempt.tokensOut !== undefined) stage.tokens_out = (stage.tokens_out ?? 0) + attempt.tokensOut;
    if (attempt.tokensIn === undefined || attempt.tokensOut === undefined) stage.tokens_partial = true;
    if (attempt.costUsd === null || attempt.costSource === 'unknown') stage.costs.unknown_requests++;
    else if (attempt.costSource === 'provider') stage.costs.provider_usd += attempt.costUsd;
    else stage.costs.estimated_usd += attempt.costUsd;
  };

  finish(outcome: UsageStage['outcome'], usageId?: string): UsageStage {
    return {
      ...this.stage, outcome,
      costs: { ...this.stage.costs },
      retries: { ...this.stage.retries },
      ...(usageId && { usage_id: usageId }),
    };
  }
}

export function reviewUsage(review: UsageStage, intent: UsageStage | undefined): ReviewUsage {
  return {
    review,
    ...(intent && { intent }),
    partial: !intent || !review.requests ||
      Boolean(review.costs.unknown_requests || intent.costs.unknown_requests),
  };
}

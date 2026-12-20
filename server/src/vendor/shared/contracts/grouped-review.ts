import { z } from 'zod';
import { FindingRecord } from './review-api.js';

export const ReviewAgentEstimate = z.object({
  id: z.string().uuid(),
  name: z.string(),
  provider: z.string(),
  model: z.string(),
  duration_ms: z.number().nullable(),
  cost_usd: z.number().nullable(),
});
export type ReviewAgentEstimate = z.infer<typeof ReviewAgentEstimate>;

export const GroupedReviewChild = z.object({
  run_id: z.string().uuid(),
  agent_id: z.string().uuid(),
  agent_name: z.string(),
  status: z.enum(['running', 'done', 'failed', 'cancelled']),
  error: z.string().nullable(),
  cost_usd: z.number().nullable(),
  findings: z.array(FindingRecord),
});
export type GroupedReviewChild = z.infer<typeof GroupedReviewChild>;

export const GroupedReview = z.object({
  id: z.string().uuid(),
  pr_id: z.string().uuid(),
  pr_number: z.number().int(),
  repo_id: z.string().uuid(),
  children: z.array(GroupedReviewChild),
  groups: z.array(z.object({
    members: z.array(z.object({ run_id: z.string().uuid(), finding: FindingRecord })).min(1),
    conflict: z.boolean(),
  })),
});
export type GroupedReview = z.infer<typeof GroupedReview>;

export const GroupedReviewHistory = z.object({
  runs: z.array(GroupedReview.pick({ id: true, pr_number: true }).extend({
    pr_title: z.string(),
    repo_full_name: z.string(),
    ran_at: z.string().datetime(),
  })),
  next_cursor: z.string().uuid().nullable(),
});
export type GroupedReviewHistory = z.infer<typeof GroupedReviewHistory>;

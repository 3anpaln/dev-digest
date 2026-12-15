import { z } from 'zod';
import { EvalCaseOutcome, EvalMetrics, EvalModel } from './eval-pipeline.js';

const limits = z.object({
  maxCostUsd: z.number().finite().positive().max(1000).multipleOf(0.01),
  maxRequests: z.number().int().min(1).max(100),
});

export const L06Settings = limits.extend({ model: EvalModel.nullable() }).strict();
export type L06Settings = z.infer<typeof L06Settings>;
export const L06SettingsView = z.object({ settings: L06Settings, canEdit: z.boolean() });
export type L06SettingsView = z.infer<typeof L06SettingsView>;

export const L06Start = z.object({ requestId: z.string().uuid(), sets: z.number().int().min(1).max(10) }).strict();
export type L06Start = z.infer<typeof L06Start>;
const condition = z.enum(['baseline', 'modified', 'poor']);
export const L06Experiment = z.object({
  id: z.string().uuid(),
  status: z.enum(['queued', 'running', 'completed', 'inconclusive', 'stopped']),
  reason: z.string().nullable(),
  settings: limits.extend({ model: EvalModel }),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
  requestedSets: z.number().int(),
  datasetVersion: z.string(),
  scorerVersion: z.string(),
  attempts: z.array(z.object({
    set: z.number().int(), condition,
    state: z.enum(['reserved', 'charged', 'uncertain', 'released']),
    boundUsd: z.number(), costUsd: z.number().nullable(),
    dispatched: z.boolean().nullable(),
    tokensIn: z.number().int().nonnegative().optional(),
    tokensOut: z.number().int().nonnegative().optional(),
    costSource: z.enum(['provider', 'estimate', 'unknown']).optional(),
    outcome: z.enum(['succeeded', 'invalid_output', 'output_limit', 'provider_error', 'transport_error']).optional(),
  })),
  results: z.array(z.object({
    set: z.number().int(), condition, promptVersion: z.string(), metrics: EvalMetrics,
    outcomes: z.array(EvalCaseOutcome),
  })),
});
export type L06Experiment = z.infer<typeof L06Experiment>;
export const L06ExperimentView = z.object({ experiment: L06Experiment.nullable() });
export type L06ExperimentView = z.infer<typeof L06ExperimentView>;

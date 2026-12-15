import type { EvalDatasetOwner, EvalRunOptions, EvalRunStart } from '@devdigest/shared';
import type { z } from 'zod';
import { AppError, NotFoundError, ValidationError } from '../../platform/errors.js';
import { buildEvalDataset, previewEvalRun } from './run-plan.js';
import type { EvalActor, EvalModels, EvalRunStore } from './ports.js';

export class EvalRuns {
  constructor(
    private readonly store: EvalRunStore,
    private readonly models: EvalModels,
    private readonly schedule: (id: string) => void,
  ) {}

  private async plan(workspaceId: string, agentId: string, options: EvalRunOptions, refreshModels = false) {
    const earlier = options.baselineId ? await this.store.run(workspaceId, options.baselineId) : undefined;
    const owner = options.owner ?? earlier?.summary.owner ?? { kind: 'agent' as const, id: agentId };
    if (owner.kind === 'agent' && owner.id !== agentId) throw new NotFoundError('This reviewer does not own the selected dataset.');
    if (earlier && (earlier.summary.owner.kind !== owner.kind || earlier.summary.owner.id !== owner.id ||
        (earlier.summary.status !== 'completed' && earlier.summary.status !== 'failed'))) {
      throw new NotFoundError('Replay dataset not found.');
    }
    const [ownerName, agent] = await Promise.all([this.store.ownerName(workspaceId, owner), this.store.agent(workspaceId, agentId)]);
    if (owner.kind === 'skill' && !agent.skills.some(({ id }) => id === owner.id)) {
      throw new ValidationError('Choose a reviewer linked to this enabled skill.');
    }
    let dataset = earlier?.snapshot.dataset;
    if (dataset) {
      const baselineCases = dataset.inputs.flatMap(({ cases }) => cases.map(({ id }) => id));
      if (await this.store.hasArchivedCases(workspaceId, owner, baselineCases)) {
        throw new ValidationError('Restore the archived cases from this baseline before replaying it.');
      }
    } else {
      const activeCases = await this.store.activeCases(workspaceId, owner);
      const selected = options.caseIds && new Set(options.caseIds);
      const cases = selected ? activeCases.filter(({ id }) => selected.has(id)) : activeCases;
      if (selected && cases.length !== selected.size) {
        throw new ValidationError('Some selected cases are no longer active in this dataset. Select cases again.');
      }
      dataset = buildEvalDataset(owner, ownerName, cases);
    }
    return previewEvalRun(dataset, agent, await this.models.catalog(refreshModels), this.models, options, earlier?.snapshot);
  }

  async preview(actor: EvalActor, agentId: string, options: EvalRunOptions) {
    await this.store.requireRole(actor, true);
    return (await this.plan(actor.workspaceId, agentId, options)).preview;
  }

  async start(actor: EvalActor, agentId: string, input: z.infer<typeof EvalRunStart>) {
    await this.store.requireRole(actor, true);
    const { workspaceId } = actor;
    const existing = await this.store.existing(workspaceId, input.requestId, agentId, input.planId);
    if (existing) return existing;
    const { preview, snapshot } = await this.plan(workspaceId, agentId, input.options, true);
    if (!snapshot || preview.planId !== input.planId) {
      throw new AppError('eval_plan_changed', 'The run plan changed. Review the new preview before starting.', 409);
    }
    const saved = await this.store.start({
      workspaceId, snapshot, planId: input.planId, requestId: input.requestId,
      plannedRequests: preview.plannedRequests, maxAttempts: preview.maxAttempts,
    });
    if (saved.status === 'queued') this.schedule(saved.id);
    return saved;
  }

  async list(actor: EvalActor, owner: EvalDatasetOwner | undefined, cursor?: string) {
    await this.store.requireRole(actor, false);
    return this.store.runs(actor.workspaceId, owner, cursor);
  }

  async detail(actor: EvalActor, id: string) {
    await this.store.requireRole(actor, false);
    const { summary, snapshot } = await this.store.run(actor.workspaceId, id);
    return { ...summary, systemPrompt: snapshot.systemPrompt, results: await this.store.results(id) };
  }

  async agents(actor: EvalActor, skillId: string) {
    await this.store.requireRole(actor, false);
    return this.store.eligibleAgents(actor.workspaceId, skillId);
  }
}

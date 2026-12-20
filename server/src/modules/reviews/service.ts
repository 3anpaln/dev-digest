import type { Container } from '../../platform/container.js';
import type { FindingActionKind, RunEventKind, RunTrace } from '@devdigest/shared';
import { AppError, NotFoundError } from '../../platform/errors.js';
import type { AgentRow } from '../../db/rows.js';
import { ReviewRepository } from './repository.js';
import { type ReviewDto, type ReviewDtoFinding } from './helpers.js';
import { ReviewRunExecutor, type Logger, type ReviewJob } from './run-executor.js';
import { actOnFinding as actOnFindingImpl } from './findings.js';
import { loggedCost } from '../pulls/latest-run.js';
import { findingRowToDto, reviewToDto } from './helpers.js';
import type { GroupedReview, GroupedReviewChild, GroupedReviewHistory, ReviewAgentEstimate } from '@devdigest/shared';
import { groupFindings, HISTORY_LIMIT, HISTORY_WINDOW_MS, medianEstimate } from './grouped-review-policy.js';
import { wrapUntrusted } from '@devdigest/reviewer-core';
import { isStudioSkill } from '../skills/repository.js';
import { getRunFindings, type RunFindingQuery } from './run-findings.js';

// Re-export DTO types + converters for backward-compatible imports from
// './service.js' (these previously lived here; logic now in ./helpers.ts).
export { findingRowToDto, reviewToDto } from './helpers.js';
export type { ReviewDto, ReviewDtoFinding } from './helpers.js';

/**
 * Review service (the core). Orchestrates:
 *   diff → assemblePrompt(system + repo-map + diff)
 *        → llm.completeStructured({ schema: Review }) (single-pass)
 *        → groundFindings(...) (citation gate — drops findings off the diff)
 *        → persist reviews + kept findings (+ grounding summary)
 *   while streaming RunEvents over container.runBus, and on completion writing
 *   the whole log as ONE RunTrace doc + an agent_runs row.
 *
 * Also: the finding accept/dismiss actions. The bulky run execution lives in
 * run-executor; this class keeps the public method surface.
 */
export class ReviewService {
  private repo: ReviewRepository;
  private agents: Container['agentsRepo'];
  private executor: ReviewRunExecutor;

  constructor(private container: Container) {
    this.repo = new ReviewRepository(container.db);
    this.agents = container.agentsRepo;
    this.executor = new ReviewRunExecutor(container, this.repo);
  }

  // ===========================================================================
  // Run a review for one or all enabled agents on a PR.
  // ===========================================================================

  /**
   * Resolve which agents to run. `all` → all enabled agents; else a single agent.
   */
  async resolveTargets(
    workspaceId: string,
    opts: { agentId?: string; all?: boolean; agentIds?: string[] },
  ): Promise<AgentRow[]> {
    if (opts.agentIds) {
      const eligible = new Map((await this.agents.listEnabled(workspaceId)).map((agent) => [agent.id, agent]));
      return opts.agentIds.map((id) => {
        const agent = eligible.get(id);
        if (!agent) throw new NotFoundError('Eligible agent not found');
        return agent;
      });
    }
    if (opts.all) return this.agents.listEnabled(workspaceId);
    if (opts.agentId) {
      const agent = await this.agents.getById(workspaceId, opts.agentId);
      if (!agent) throw new NotFoundError('Agent not found');
      return [agent];
    }
    throw new AppError('invalid_run_request', 'Provide agentId or all:true', 400);
  }

  /** Delete a whole review run (one agent's pass) + its findings (cascade). */
  async deleteReview(workspaceId: string, reviewId: string): Promise<boolean> {
    return this.repo.deleteReview(workspaceId, reviewId);
  }

  /** In-flight runs for a PR (server-side source of truth, survives reload). */
  async activeRuns(workspaceId: string, prId: string) {
    return this.repo.activeRunsForPull(workspaceId, prId);
  }

  /** All runs for a PR (any status), newest first — the run history (incl. failures). */
  async listRuns(workspaceId: string, userId: string, prId: string) {
    return this.repo.listRunsForPull(workspaceId, userId, prId);
  }

  /** Delete one run from the history (+ its trace). */
  async deleteRun(workspaceId: string, runId: string): Promise<boolean> {
    return this.repo.deleteAgentRun(workspaceId, runId);
  }

  /**
   * Claim cancellation in the database before signalling the executor.
   * This also cancels a running row whose executor is no longer present.
   */
  async cancelRun(workspaceId: string, runId: string): Promise<boolean> {
    const cancelled = await this.repo.cancelRunIfRunning(workspaceId, runId);
    if (!cancelled) return false;
    this.container.runBus.cancel(runId);
    this.publish(runId, 'info', 'Cancellation requested — stopping…');
    this.container.runBus.closeStream(runId);
    return true;
  }

  /** Reap runs left 'running' by a previous (now-dead) process. Called on boot. */
  async reapStaleRuns(): Promise<number> {
    return this.repo.reapStaleRunningRuns();
  }

  /**
   * Run a review for each target agent. Each agent gets its own runId
   * (= agent_runs.id) created up-front so the SSE route can be subscribed
   * before/while the run progresses. A partial failure in one agent does not
   * abort the others.
   */
  async runReview(
    workspaceId: string,
    prId: string,
    targets: AgentRow[],
    logger?: Logger,
    grouped = false,
  ): Promise<{ runs: { run_id: string; agent_id: string; agent_name: string }[]; reviews: ReviewDto[]; multi_agent_run_id?: string }> {
    const pull = await this.repo.getPull(workspaceId, prId);
    if (!pull) throw new NotFoundError('Pull request not found');
    const repo = await this.repo.getRepo(pull.repoId);
    if (!repo || repo.workspaceId !== workspaceId) throw new NotFoundError('Repo not found');

    // Create the agent_run rows up front so a runId is available IMMEDIATELY —
    // the client persists these in global state and subscribes to the SSE
    // stream. The actual (slow) review runs in the background below.
    const runs: { run_id: string; agent_id: string; agent_name: string }[] = [];
    const jobs: ReviewJob[] = [];
    const prepared = await Promise.all(targets.map(async (agent) => {
      const linked = await this.agents.linkedSkills(workspaceId, agent.id).catch((err: unknown) => {
        logger?.error({ err, agentId: agent.id }, 'review: could not resolve agent skills');
        return undefined;
      });
      const effective = linked?.filter(({ skill }) => skill.enabled) ?? [];
      const skills = effective.map(({ skill: { id, name, version } }) => ({ id, name, version }));
      const attachments = await this.container.projectContext.captureSelection(workspaceId, repo.id, agent.id, skills)
        .catch(() => undefined);
      return { agent, linked, effective, skills, attachments };
    }));

    const persist = async (store: ReviewRepository) => {
      const parentId = grouped ? await store.createGroup(workspaceId, prId) : undefined;
      for (const { agent, linked, effective, skills, attachments } of prepared) {
        const runId = await store.createAgentRun({
          ...(parentId ? { multiAgentRunId: parentId, launchAgentId: agent.id, launchAgentName: agent.name } : {}),
          workspaceId,
          agentId: agent.id,
          prId,
          provider: agent.provider,
          model: agent.model,
          skillSnapshot: skills,
        });
        runs.push({ run_id: runId, agent_id: agent.id, agent_name: agent.name });
        jobs.push({
          agent,
          runId,
          skills,
          skillBodies: effective.map(({ skill }) => isStudioSkill(skill)
            ? skill.body
            : wrapUntrusted('legacy-skill', skill.body)),
          skillConfigurationFailed: linked === undefined,
          attachments,
        });
      }
      return parentId;
    };
    const parentId = grouped ? await this.repo.transaction(persist) : await persist(this.repo);

    // Fire-and-forget: the HTTP response returns now with the runIds; reviews
    // are persisted as each agent finishes and the client refetches on SSE done.
    void this.executor.executeRuns(workspaceId, pull, repo, jobs, logger, grouped).catch((err) => {
      logger?.error({ prId, err: (err as Error).message }, 'review: background execution crashed');
    });

    return { runs, reviews: [], ...(parentId ? { multi_agent_run_id: parentId } : {}) };
  }

  private publish(runId: string, kind: RunEventKind, msg: string, data?: unknown) {
    return this.container.runBus.publish(runId, kind, msg, data);
  }

  // ===========================================================================
  // Finding actions
  // ===========================================================================

  async actOnFinding(
    workspaceId: string,
    findingId: string,
    action: FindingActionKind,
  ): Promise<{ finding: ReviewDtoFinding }> {
    return actOnFindingImpl(this.repo, workspaceId, findingId, action);
  }

  // ===========================================================================
  // Reads
  // ===========================================================================

  async agentEstimates(workspaceId: string, prId: string): Promise<ReviewAgentEstimate[]> {
    const pull = await this.repo.getPull(workspaceId, prId);
    if (!pull || (await this.repo.getRepo(pull.repoId))?.workspaceId !== workspaceId) {
      throw new NotFoundError('Pull request not found');
    }
    const agents = await this.agents.listEnabled(workspaceId);
    const since = new Date(Date.now() - HISTORY_WINDOW_MS);
    return Promise.all(agents.map(async ({ id, name, provider, model }) => {
      const history = await this.repo.successfulHistory(workspaceId, { id, provider, model }, since, HISTORY_LIMIT);
      return {
        id, name, provider, model,
        duration_ms: medianEstimate(history.map(({ duration }) => duration)),
        cost_usd: medianEstimate(history.map((row) => loggedCost(row.log, row.id))),
      };
    }));
  }

  async groupedReviewHistory(workspaceId: string, limit: number, cursor?: string): Promise<GroupedReviewHistory> {
    const rows = await this.repo.listGroups(workspaceId, limit + 1, cursor);
    const runs = rows.slice(0, limit).map(({ ranAt, ...run }) => ({ ...run, ran_at: ranAt.toISOString() }));
    return { runs, next_cursor: rows.length > limit ? runs.at(-1)!.id : null };
  }

  async groupedReview(workspaceId: string, id: string): Promise<GroupedReview> {
    const rows = await this.repo.groupRows(workspaceId, id);
    const first = rows[0];
    if (!first) throw new NotFoundError('Grouped review not found');

    const byRun = new Map<string, GroupedReviewChild>();
    for (const { run, finding, log } of rows) {
      if (!run?.launchAgentId || !run.launchAgentName) continue;
      let child = byRun.get(run.id);
      if (!child) {
        const status = run.status === 'done' || run.status === 'running' || run.status === 'cancelled'
          ? run.status : 'failed';
        child = {
          run_id: run.id, agent_id: run.launchAgentId, agent_name: run.launchAgentName, status,
          error: run.error, cost_usd: loggedCost(log, run.id), findings: [],
        };
        byRun.set(run.id, child);
      }
      if (finding) child.findings.push(findingRowToDto(finding));
    }
    const children = [...byRun.values()];
    return {
      id, pr_id: first.parent.prId, pr_number: first.number, repo_id: first.repoId,
      children, groups: groupFindings(children),
    };
  }

  async reviewsForPull(workspaceId: string, prId: string): Promise<ReviewDto[]> {
    const pull = await this.repo.getPull(workspaceId, prId);
    if (!pull) throw new NotFoundError('Pull request not found');
    const rows = await this.repo.reviewsForPull(workspaceId, prId);
    const names = new Map<string, string>();
    for (const { review } of rows) {
      if (review.agentId && !names.has(review.agentId)) {
        const a = await this.agents.getById(workspaceId, review.agentId);
        if (a) names.set(review.agentId, a.name);
      }
    }
    return rows.map(({ review, findings }) =>
      reviewToDto(review, findings, review.agentId ? names.get(review.agentId) : null),
    );
  }

  async getRunTrace(workspaceId: string, userId: string, runId: string): Promise<RunTrace | undefined> {
    const trace = await this.repo.getRunTrace(workspaceId, userId, runId);
    if (!trace) return undefined;
    return { ...trace, stats: { ...trace.stats, cost_usd: loggedCost(trace.log, runId) } };
  }

  canReadRunEvents(workspaceId: string, userId: string, runId: string): Promise<boolean> {
    return this.repo.canReadRunEvents(workspaceId, userId, runId);
  }

  getRunFindings(workspaceId: string, runId: string, query: RunFindingQuery) {
    return getRunFindings(
      (workspace, run, selection) => this.repo.readRunFindings(workspace, run, selection),
      workspaceId, runId, query,
    );
  }
}

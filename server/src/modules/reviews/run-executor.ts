import type { Container } from '../../platform/container.js';
import type { PrIntentRecord, PromptAssembly, Provider, Review, RunSkill, RunTrace, UnifiedDiff } from '@devdigest/shared';
import { reviewPullRequest, countBlockers } from '@devdigest/reviewer-core';
import { RunLogger, savedLog } from '../../platform/run-logger.js';
import * as schema from '../../db/schema.js';
import type { AgentRow } from '../../db/rows.js';
import type { ReviewRepository, FindingRow, PullRow, ReviewRow } from './repository.js';
import { REVIEW_STRATEGY } from './constants.js';
import { taskLine } from './helpers.js';
import { loadReviewDiff, type ReviewDiffRevision } from './diff-loader.js';
import { reviewUsage, UsageCollector, type UsageStage } from './model-usage.js';
import { resolveReviewContext, type RunAttachment } from './project-context.js';
import { saveReviewReplayEvidence } from './replay-evidence.js';

/** Thrown by a run when the user cancels it mid-flight (between map files). */
export class RunCancelledError extends Error {
  constructor() {
    super('Run cancelled');
    this.name = 'RunCancelledError';
  }
}

/** Minimal structured logger (pino-compatible: (obj, msg)) for runtime logs. */
export type Logger = {
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
  debug: (obj: unknown, msg?: string) => void;
};

// A reduced "Review per file" — same schema as Review (the model returns a small
// Review per file; we merge findings + take the worst verdict / mean score).
export type RunOutcome = {
  review: ReviewRow;
  findings: FindingRow[];
  grounding: string;
  raw: Review;
};

export interface ReviewJob {
  agent: AgentRow;
  runId: string;
  skills: RunSkill[];
  skillBodies: string[];
  skillConfigurationFailed: boolean;
  attachments: RunAttachment[] | undefined;
}

/**
 * Owns the background execution of queued agent runs (extracted from
 * ReviewService; behaviour unchanged). Loads the diff + intent once, then
 * map-reduces each agent, streaming events over the runBus and persisting each
 * review. Per-agent failures are isolated.
 */
export class ReviewRunExecutor {
  constructor(
    private container: Container,
    private repo: ReviewRepository,
  ) {}

  /**
   * Background execution of the queued agent runs (NOT awaited by the route).
   * Loads the diff + intent once, then map-reduces each agent, streaming events
   * over the runBus and persisting each review. Per-agent failures are isolated.
   */
  async executeRuns(
    workspaceId: string,
    pull: PullRow,
    repo: typeof schema.repos.$inferSelect,
    jobs: ReviewJob[],
    logger?: Logger,
    parallel = false,
  ): Promise<void> {
    // ONE logger fanned out over every queued run: shared pre-work (diff +
    // intent) is streamed into each target agent's Live Log and persisted into
    // each run's trace. Per-agent work below narrows it to a single run.
    const runLog = new RunLogger(
      this.container.runBus,
      jobs.map((j) => j.runId),
      logger,
      { prId: pull.id },
    );

    // Pre-work failure (e.g. diff load) fails EVERY queued run. The error was
    // already emitted via runLog (fanned out → in each run's buffer); here we
    // mark the rows failed and persist the buffered log so it survives a reload.
    const failAll = async (msg: string) => {
      for (const { runId, agent } of jobs) {
        await this.repo
          .completeAgentRun(runId, {
            status: 'failed',
            durationMs: 0,
            tokensIn: 0,
            tokensOut: 0,
            findingsCount: 0,
            grounding: '0/0 passed',
            error: msg,
          })
          .catch(() => undefined);
        await this.repo
          .saveRunTrace(runId, this.traceFromBuffer(runId, pull, agent, '0/0 passed'))
          .catch(() => undefined);
        this.container.runBus.complete(runId);
      }
    };

    let diff: UnifiedDiff;
    let diffRevision: ReviewDiffRevision | undefined;
    const launchBaseSha = pull.baseSha;
    try {
      pull = await this.container.intent.refreshPull(pull, repo);
      ({ diff, revision: diffRevision } = await runLog.step('Loading PR diff', () => loadReviewDiff(this.container, this.repo, workspaceId, pull, repo), {
        kind: 'tool',
      }));
    } catch (err) {
      runLog.error(`Failed to load PR diff: ${(err as Error).message}`);
      await failAll(`Failed to load PR diff: ${(err as Error).message}`);
      return;
    }
    runLog.info(`Diff ready — ${diff.files.length} changed file(s); starting ${jobs.length} agent run(s)`);

    const intentNeeded = () => jobs.some(({ runId }) => !this.container.runBus.isComplete(runId));
    let intentUsage: UsageStage | undefined;
    const intent = intentNeeded()
      ? await this.container.intent.resolve(
        pull, repo, diff, (message, data) => runLog.info(message, { intent: data }), {
          isNeeded: intentNeeded,
          onUsage: (usage) => { intentUsage = usage; },
        },
      )
        .catch(() => {
          runLog.info('PR intent is unavailable. Continuing with the diff.');
          return undefined;
        })
      : undefined;

    const executeJob = async (job: ReviewJob) => {
      const { agent, runId } = job;
      const agentStart = Date.now();
      logger?.info(
        { runId, agent: agent.name, provider: agent.provider, model: agent.model, prId: pull.id },
        `review: agent "${agent.name}" started (${agent.provider}/${agent.model})`,
      );
      try {
        const outcome = await this.runOneAgent(
          workspaceId, pull, repo, diff, diffRevision, job, runLog, launchBaseSha ?? pull.baseSha, intent, intentUsage,
        );
        logger?.info(
          {
            runId,
            agent: agent.name,
            findings: outcome.findings.length,
            grounding: outcome.grounding,
            durationMs: Date.now() - agentStart,
          },
          `review: agent "${agent.name}" done — ${outcome.findings.length} finding(s)`,
        );
      } catch (err) {
        // runOneAgent already persisted the failure/cancel (status + error +
        // trace) and completed the bus; here we only log at the run level.
        const cancelled = err instanceof RunCancelledError;
        logger?.[cancelled ? 'info' : 'error'](
          { runId, agent: agent.name, err: (err as Error).message, durationMs: Date.now() - agentStart },
          `review: agent "${agent.name}" ${cancelled ? 'cancelled' : 'failed'}`,
        );
      }
    };
    if (parallel) {
      await Promise.all(jobs.map(executeJob));
    } else {
      for (const job of jobs) await executeJob(job);
    }
  }

  /** Execute a single agent's review against a PR, streaming progress. */
  private async runOneAgent(
    workspaceId: string,
    pull: PullRow,
    repo: typeof schema.repos.$inferSelect,
    diff: UnifiedDiff,
    diffRevision: ReviewDiffRevision | undefined,
    job: ReviewJob,
    parentLog: RunLogger,
    baseSha: string | null | undefined,
    intent?: PrIntentRecord,
    intentUsage?: UsageStage,
  ): Promise<RunOutcome> {
    const { agent, runId, skills, skillBodies, skillConfigurationFailed, attachments } = job;
    let firstDispatchAt: string | undefined;
    let firstAssembly: PromptAssembly | undefined;
    let dispatchedContext: RunTrace['project_context'];
    let skillDispatchWrite: Promise<void> | undefined;
    const start = Date.now();
    const usage = new UsageCollector(agent.model);
    // Narrow the fanned-out pre-work logger to THIS run; the shared diff/intent
    // events are already in this run's buffer, so the persisted trace below
    // (built from the buffer) includes them too.
    const runLog = parentLog.forRun(runId, { agent: agent.name });

    runLog.info(`Starting review with agent "${agent.name}" (${agent.provider}/${agent.model})`);

    try {
      if (skillConfigurationFailed) throw new Error('Could not load the saved skills for this agent');
      if (!attachments) throw new Error('Could not load saved Project Context attachments. Check the agent Context and enabled skills.');
      const context = await resolveReviewContext(this.container.projectContext, {
        workspaceId,
        repoId: repo.id,
        revision: baseSha,
        provider: agent.provider as Provider,
        model: agent.model,
        attachments,
        report: (message) => runLog.info(message),
      });
      // Resolve the agent's LLM provider. (container.llm throws if the provider
      // key is missing — caught below and persisted as a failed run.)
      const llm = await runLog.step(
        `Resolving ${agent.provider} provider`,
        () => this.container.llm(agent.provider as Provider),
        { kind: 'tool' },
      );

      // Per-agent repo-intel toggle (Agent editor). When an agent opts out we
      // skip all enrichment entirely so its prompt is identical to the
      // repo-intel-off baseline — independent of the global REPO_INTEL_ENABLED
      // flag, which still gates the facade internally.
      const repoIntelOn = agent.repoIntel !== false;
      if (!repoIntelOn) runLog.info('Repo intel disabled for this agent — skipping context enrichment');

      // T1.3 — callers-in-prompt. Best-effort: when repo-intel is off the facade
      // returns []; we omit the section and behavior is identical to the
      // pre-T1.3 prompt (acceptance #10).
      const callersDigest = repoIntelOn
        ? await this.buildCallersDigest(pull.repoId, diff, runLog)
        : undefined;

      // T3 — repo skeleton + "changed files are top-5%" framing. Both best-
      // effort: when repo-intel is off / unindexed the facade degrades and the
      // prompt is identical to the pre-T3 shape.
      const repoMap = repoIntelOn ? await this.buildRepoMapDigest(pull.repoId, runLog) : undefined;
      const rankNote = repoIntelOn ? await this.buildRankNote(pull.repoId, diff, runLog) : '';

      const task = taskLine(pull) + rankNote;

      // ---- Engine: assemble → single-pass → grounding -----------------------
      // The pure review pipeline lives in @devdigest/reviewer-core (shared with
      // the CI runner). The service owns only I/O: repo-intel context resolution
      // above, and persistence + observability below.
      const outcome = await reviewPullRequest({
        systemPrompt: agent.systemPrompt,
        skills: skillBodies,
        ...(context && {
          projectContext: context.documents,
          maxOutputTokens: context.outputTokens,
          checkInputBudget: context.checkInputBudget,
        }),
        onAttemptDispatch: (assembly) => {
          if (firstDispatchAt) return;
          firstDispatchAt = new Date().toISOString();
          firstAssembly = assembly;
          dispatchedContext = context?.evidence;
          runLog.info(`Using ${skills.length} ${skills.length === 1 ? 'skill' : 'skills'} in the review prompt`);
          if (skills.length === 0) return;
          skillDispatchWrite = this.repo.recordSkillDispatch(runId, firstDispatchAt).catch(() => {
            runLog.info('Skill usage will be recorded when the run finishes');
          });
        },
        model: agent.model,
        onAttemptUsage: usage.record,
        diff,
        intent,
        llm,
        // Per-agent review strategy (configured in the Agent editor); falls back
        // to the studio default. single-pass = whole diff in one call.
        strategy: agent.strategy ?? REVIEW_STRATEGY,
        // T1.3 — pass the callers digest only when we built one. assemblePrompt
        // omits the section when this is empty/undefined.
        ...(callersDigest ? { callers: callersDigest } : {}),
        // T3 — repo skeleton, same omit-when-empty contract.
        ...(repoMap ? { repoMap } : {}),
        // PR author's description/body — untrusted; assemblePrompt wraps +
        // truncates it. Omitted when the PR has no body.
        ...(pull.body ? { prDescription: pull.body } : {}),
        task,
        sessionId: `${repo.owner}/${repo.name}#${pull.number}:${agent.name}`,
        onEvent: (e) => runLog.event(e.kind, e.msg, e.data),
        checkCancelled: () => {
          const bus = this.container.runBus;
          if (bus.isCancelled(runId) || bus.isComplete(runId)) throw new RunCancelledError();
        },
      });
      // Finish the pending trace write before replacing it with the final document.
      await skillDispatchWrite;
      const { tokensIn, tokensOut, grounding } = outcome;

      const keptFindings = outcome.review.findings;

      const result = await this.repo.transaction(async (repo) => {
        // ---- Persist review + findings ----------------------------------------
        const review = await repo.insertReview({
          workspaceId,
          prId: pull.id,
          agentId: agent.id,
          runId,
          kind: 'review',
          verdict: outcome.review.verdict,
          summary: outcome.review.summary,
          score: outcome.review.score,
          model: agent.model,
        });
        const findingRows = await repo.insertFindings(review.id, keptFindings);

        // Mark the commit this review ran against so the PR list can tell
        // reviewed / needs-review (head moved) / stale apart.
        await repo.markReviewed(pull.id, pull.headSha);

        const durationMs = Date.now() - start;

        // Deterministic blocker count (severity ≥ the agent's gate) — the signal
        // the timeline colors on, NOT the model's self-reported verdict.
        const blockers = countBlockers(keptFindings, agent.ciFailOn);

        // ---- Observability: agent_runs + ONE run_traces document --------------
        const completed = await repo.completeAgentRun(runId, {
          status: 'done',
          durationMs,
          tokensIn,
          tokensOut,
          findingsCount: findingRows.length,
          grounding,
          score: outcome.review.score,
          blockers,
          error: null,
        });

        if (!completed) throw new RunCancelledError();

        const trace: RunTrace = {
          config: {
            agent: agent.name,
            version: String(agent.version),
            provider: agent.provider,
            model: agent.model,
            pr: pull.number,
            source: 'local',
          },
          stats: {
            duration_ms: durationMs,
            tokens_in: tokensIn,
            tokens_out: tokensOut,
            findings: findingRows.length,
            grounding,
          },
          prompt_assembly: outcome.assembly,
          skills_used: skills,
          tool_calls: outcome.chunks.map((c) => ({
            tool: 'review_file',
            args: c.label,
            meta: outcome.mode,
            ms: Math.round(durationMs / Math.max(outcome.chunks.length, 1)),
          })),
          raw_output: outcome.raw,
          memory_pulled: [],
          specs_read: dispatchedContext?.documents.map(({ path }) => path) ?? [],
          ...(dispatchedContext && { project_context: dispatchedContext }),
          // Persisted log = the run's FULL event buffer (incl. shared pre-work:
          // diff load + intent), not just events recorded inside this method.
          log: savedLog(this.container.runBus, runId),
        };
        await repo.saveRunTrace(runId, {
          ...trace,
          usage_summary: reviewUsage(usage.finish('succeeded'), intentUsage),
        }, firstDispatchAt);

        return { review, findings: findingRows, grounding, raw: outcome.review };
      }).catch((error: unknown) => {
        if (!context || error instanceof RunCancelledError) throw error;
        // Query errors can contain model output which quotes the attached Markdown.
        throw new Error('Could not persist the review and its run trace.');
      });
      const frozenContext = {
        task, callers: callersDigest, repoMap,
        intent: intent && {
          summary: intent.summary, in_scope: intent.in_scope, out_of_scope: intent.out_of_scope,
          confidence: intent.confidence,
        },
        projectContext: context?.documents.map(({ path, content }) => ({ path, content })),
      };
      try {
        const stored = diffRevision && await saveReviewReplayEvidence(this.container.db, runId, {
          rawDiff: diff.raw,
          metadata: {
            title: pull.title, description: pull.body ?? undefined, prId: pull.id,
            repoId: pull.repoId, number: pull.number, ...diffRevision,
          },
          context: frozenContext,
          omissions: Object.entries(frozenContext).filter(([, item]) => !item).map(([key]) => key),
        }, skills.map(({ id }) => id));
        if (!stored) runLog.info('Replay evidence requires a verified revision and a supported fixture');
      } catch {
        runLog.info('Replay evidence could not be stored for this review');
      }
      runLog.result(`Persisted review ${result.review.id} with ${result.findings.length} finding(s)`);
      runLog.info('Run complete; trace persisted');
      this.container.runBus.complete(runId);
      return result;
    } catch (err) {
      // Failure/cancel: persist status + the error text + the log-so-far so the
      // run (and WHY it failed) is visible on the UI after a reload.
      const cancelled = err instanceof RunCancelledError;
      const status = cancelled ? 'cancelled' : 'failed';
      const msg = cancelled ? 'Cancelled by user' : (err as Error).message;
      runLog.error(cancelled ? 'Run cancelled by user' : `Run failed: ${msg}`);
      await skillDispatchWrite;
      await this.repo
        .completeAgentRun(runId, {
          status,
          durationMs: Date.now() - start,
          tokensIn: 0,
          tokensOut: 0,
          findingsCount: 0,
          grounding: '0/0 passed',
          error: msg,
        })
        .catch(() => undefined);
      await this.repo
        .saveRunTrace(runId, {
          ...this.traceFromBuffer(runId, pull, agent, '0/0 passed', Date.now() - start),
          skills_used: firstDispatchAt ? skills : [],
          ...(dispatchedContext && firstAssembly && {
            prompt_assembly: firstAssembly,
            specs_read: dispatchedContext.documents.map(({ path }) => path),
            project_context: dispatchedContext,
          }),
        }, firstDispatchAt)
        .catch(() => undefined);
      this.container.runBus.complete(runId);
      throw err;
    }
  }

  /**
   * Build a compact "Callers of changed symbols" digest for the prompt.
   *
   * Returns `undefined` when nothing should be added (flag off, no callers
   * found, or repo-intel errors) — `reviewPullRequest` omits the section in
   * that case (acceptance #10: flag off → identical prompt).
   *
   * Compact format: one bullet per caller, grouped by file. Trimmed (limit 10
   * rows per `getCallerSignatures` call) so the section stays under ~600
   * tokens even on heavy PRs.
   */
  private async buildCallersDigest(
    repoId: string,
    diff: UnifiedDiff,
    runLog: RunLogger,
  ): Promise<string | undefined> {
    const changedFiles = diff.files.map((f) => f.path);
    if (changedFiles.length === 0) return undefined;
    let rows;
    try {
      rows = await this.container.repoIntel.getCallerSignatures(repoId, changedFiles, 10);
    } catch (err) {
      // Never let an enrichment break the run — surface only as a Live Log info.
      runLog.info(`callers digest: repoIntel failed — ${(err as Error).message}`);
      return undefined;
    }
    if (rows.length === 0) return undefined;

    const byFile = new Map<string, string[]>();
    for (const r of rows) {
      const lines = byFile.get(r.file) ?? [];
      lines.push(`- \`${r.symbol}\` — ${r.signature}`);
      byFile.set(r.file, lines);
    }
    const out: string[] = [];
    for (const [file, lines] of byFile) {
      out.push(`### ${file}`);
      out.push(...lines);
    }
    runLog.info(`callers digest: ${rows.length} caller signature(s) attached`);
    return out.join('\n');
  }

  /**
   * T3 — fetch the cached repo skeleton for the prompt's `## Repo skeleton`
   * slot. Returns `undefined` when repo-intel is off / the repo isn't indexed
   * (the facade degrades), so the prompt stays identical to the pre-T3 shape.
   */
  private async buildRepoMapDigest(
    repoId: string,
    runLog: RunLogger,
  ): Promise<string | undefined> {
    try {
      const map = await this.container.repoIntel.getRepoMap(repoId);
      if (map.degraded || map.text.trim().length === 0) return undefined;
      runLog.info(`repo map: ${map.tokens} token(s) attached (cached=${map.cached})`);
      return map.text;
    } catch (err) {
      runLog.info(`repo map: repoIntel failed — ${(err as Error).message}`);
      return undefined;
    }
  }

  /**
   * T3 — a one-line "N of M changed files are in the top 5% most-depended-on"
   * note appended to the task framing, so the model prioritises hot core files.
   * Empty string when repo-intel is off / no changed file is hot.
   */
  private async buildRankNote(
    repoId: string,
    diff: UnifiedDiff,
    runLog: RunLogger,
  ): Promise<string> {
    const changedFiles = diff.files.map((f) => f.path);
    if (changedFiles.length === 0) return '';
    try {
      const ranks = await this.container.repoIntel.getFileRank(repoId, changedFiles);
      if (ranks.length === 0) return '';
      const hot = ranks.filter((r) => r.percentile >= 95);
      if (hot.length === 0) return '';
      runLog.info(`file rank: ${hot.length}/${changedFiles.length} changed file(s) in top 5%`);
      return `\n\n${hot.length} of ${changedFiles.length} changed file(s) are in the top 5% most-depended-on (high blast risk) — prioritise their correctness.`;
    } catch {
      return '';
    }
  }

  /**
   * A minimal RunTrace whose `log` is the run's full SSE buffer — persisted on
   * failure/cancel (and pre-work failures) so the events (and WHY it failed)
   * survive a reload, not just the in-memory stream.
   */
  private traceFromBuffer(
    runId: string,
    pull: PullRow,
    agent: AgentRow,
    grounding: string,
    durationMs = 0,
  ): RunTrace {
    return {
      config: {
        agent: agent.name,
        version: String(agent.version),
        provider: agent.provider,
        model: agent.model,
        pr: pull.number,
        source: 'local',
      },
      stats: { duration_ms: durationMs, tokens_in: 0, tokens_out: 0, findings: 0, grounding },
      prompt_assembly: { system: agent.systemPrompt, skills: null, memory: null, specs: null, user: '' },
      tool_calls: [],
      raw_output: '',
      memory_pulled: [],
      specs_read: [],
      log: savedLog(this.container.runBus, runId),
    };
  }
}

import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { ApiError, type Backend, type ReviewRun } from './backend.js';
import { failure, localPage, pageResult, project, success } from './results.js';

type PageArgs = { limit?: number; cursor?: string };
type RunArgs = { repo: string; pr: number; agent: string };
type FindingArgs = PageArgs & {
  run_id: string; severity?: 'CRITICAL' | 'WARNING' | 'SUGGESTION'; finding_id?: string;
};
type ConventionArgs = PageArgs & { repo: string; branch?: string; path?: string; query?: string };
type BlastArgs = { repo: string; pr: number; cursor?: string };

class InputError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function badCursor() {
  return failure('invalid_input', 'This cursor no longer matches the request. Call again without cursor.');
}

function apiFailure(error: unknown, runId?: string) {
  const opts = runId ? { run_id: runId } : undefined;
  if (error instanceof InputError) return failure(error.code, error.message, opts);
  if (!(error instanceof ApiError)) {
    return failure('upstream_error', 'DevDigest could not return this result. Check DevDigest Studio.', opts);
  }
  if (error.code === 'results_unavailable') {
    return failure('results_unavailable', 'The linked review is unavailable. Check the run in DevDigest Studio.', opts);
  }
  if (error.status === 404) {
    return failure('not_found', 'That run or finding is unavailable here. Check the run ID in DevDigest Studio.', opts);
  }
  if (error.status === 400 || error.status === 422) {
    return failure('invalid_input', 'Check the supplied values. When paging, keep the original filters or omit cursor.', opts);
  }
  if (error.status === 429) {
    return failure('throttled', 'DevDigest is busy. Wait briefly before calling again.', {
      ...opts, ...(error.retryAfter !== undefined && { retry_after_seconds: error.retryAfter }),
    });
  }
  if (error.status === 0) {
    return failure('backend_unavailable', 'Start the local DevDigest API and check its configured port.', opts);
  }
  return failure('upstream_error', 'DevDigest could not return this result. Check DevDigest Studio.', opts);
}

function running(runId: string, reason: string) {
  return success({
    run_id: runId, status: 'running',
    message: `${reason} Call get_findings with this run_id to check it.`,
  });
}

function reviewResult(run: ReviewRun, detail = false) {
  const base = { run_id: run.run_id, status: run.status };
  if (run.status === 'running') {
    return success({ ...base, message: 'The review is still running. Call get_findings with this run_id later.' });
  }
  if (run.status !== 'done') {
    return success({ ...base, message: `The review ${run.status}. Check this run in DevDigest Studio.` });
  }
  return pageResult({
    ...base, verdict: run.verdict, counts: run.counts,
    ...(run.usage && { usage: run.usage }),
    ...(run.verdict === null && { message: 'This saved review has no recorded verdict.' }),
  }, 'findings', run.findings.map(row => project({
    id: row.id, severity: row.severity, title: row.title, file: row.file,
    start_line: row.start_line, end_line: row.end_line,
    ...(detail && { rationale: row.rationale, suggestion: row.suggestion }),
  }, { title: 320, rationale: 2_000, suggestion: 2_000 }, row.cursor)), run.next_cursor, run.run_id);
}

function validPath(path: string): boolean {
  return !/[\\:\x00-\x1f\x7f]/.test(path)
    && path.split('/').every(part => part && part !== '.' && part !== '..');
}

function matchesScope(scope: string, path: string | undefined): boolean {
  if (!path || scope === 'Entire repository') return true;
  const directory = scope.endsWith('/**') ? scope.slice(0, -3) : '';
  return directory !== '' && validPath(directory)
    && (path === directory || path.startsWith(directory + '/'));
}

function validBranch(branch: string): boolean {
  return branch !== '@' && branch.toUpperCase() !== 'HEAD' && !branch.endsWith('.')
    && !/[\x00-\x20\x7f~^:?*\[\\]/.test(branch) && !branch.includes('..') && !branch.includes('@{')
    && branch.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock'));
}

export function toolHandlers(api: Backend, reviewWaitMs: number) {
  async function resolveRepo(name: string, signal: AbortSignal) {
    const repos = await api.repos(signal);
    const exact = repos.find(repo => repo.full_name === name);
    if (exact) return exact;
    const matches = repos.filter(repo => repo.full_name.toLowerCase() === name.toLowerCase());
    if (matches.length !== 1 || !matches[0]) {
      throw new InputError('repo_not_found', 'Repository not found. Check the exact owner/name or add it in DevDigest Studio.');
    }
    return matches[0];
  }

  async function readRun(runId: string, query: URLSearchParams, signal: AbortSignal) {
    const run = await api.findings(runId, query, signal);
    if (run.run_id !== runId) throw new ApiError(502, 'invalid_response');
    return run;
  }

  return {
    async list_agents({ limit = 20, cursor }: PageArgs, signal: AbortSignal) {
      try {
        const agents = (await api.agents(signal)).sort((a, b) =>
          a.name.localeCompare(b.name, 'en') || a.id.localeCompare(b.id, 'en'));
        const page = localPage(agents, limit, ['agents'], cursor);
        if (!page) return badCursor();
        return pageResult({}, 'agents', page.rows.map(({ item, cursor }) =>
          project(item, { name: 200, description: 320, model: 200 }, cursor)), page.next);
      } catch (error) {
        return apiFailure(error);
      }
    },

    async run_agent_on_pr(args: RunArgs, signal: AbortSignal) {
      const deadline = AbortSignal.timeout(reviewWaitMs);
      const attempt = AbortSignal.any([deadline, signal]);
      let prId: string;
      try {
        const repo = await resolveRepo(args.repo, attempt);
        try {
          prId = (await api.pull(repo.id, args.pr, attempt)).id;
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            return failure('pr_not_found', 'Pull request not found. Check the PR number or import it in DevDigest Studio.');
          }
          throw error;
        }
      } catch (error) {
        return apiFailure(error);
      }

      if (attempt.aborted) {
        return failure('upstream_error', 'The wait ended before a review could start. Try again when DevDigest is responsive.');
      }
      let runId: string;
      try {
        const started = (await api.start(prId, args.agent, attempt)).runs[0];
        if (!started || started.agent_id !== args.agent) throw new ApiError(502, 'invalid_response');
        runId = started.run_id;
      } catch (error) {
        if (error instanceof ApiError) {
          if (error.code === 'agent_not_found') {
            return failure('agent_not_found', 'Reviewer ID not found. Call list_agents and use an ID from its results.');
          }
          if (error.status === 404) {
            return failure('pr_not_found', 'Pull request is unavailable. Check the PR in DevDigest Studio.');
          }
          if (error.status === 0 || error.status >= 500 || error.code === 'invalid_response') {
            return failure('start_unconfirmed', 'The review may have started. Check PR run history in DevDigest Studio before retrying.');
          }
        }
        return apiFailure(error);
      }

      while (!attempt.aborted) {
        let delay = 3_000;
        try {
          const run = await readRun(runId, new URLSearchParams({ limit: '10' }), attempt);
          if (run.status !== 'running') return reviewResult(run);
        } catch (error) {
          if (attempt.aborted) break;
          if (error instanceof ApiError && error.status === 0) {
            return running(runId, 'The API connection was lost while waiting for the review.');
          }
          if (!(error instanceof ApiError && error.status === 429)) return apiFailure(error, runId);
          delay = Math.max(delay, (error.retryAfter ?? 0) * 1000);
        }
        await wait(delay, undefined, { signal: attempt }).catch(() => undefined);
      }
      return running(runId, 'The wait ended while the review was running.');
    },

    async get_findings(args: FindingArgs, signal: AbortSignal) {
      const query = new URLSearchParams();
      if (args.finding_id) {
        if (args.severity !== undefined || args.limit !== undefined || args.cursor !== undefined) {
          return failure('invalid_input', 'Use finding_id with run_id only. Remove severity, limit, and cursor.');
        }
        query.set('finding_id', args.finding_id);
      } else {
        query.set('limit', String(args.limit ?? 10));
        if (args.severity) query.set('severity', args.severity);
        if (args.cursor) query.set('cursor', args.cursor);
      }
      try {
        return reviewResult(await readRun(args.run_id, query, signal), args.finding_id !== undefined);
      } catch (error) {
        return apiFailure(error, args.run_id);
      }
    },

    async get_conventions(args: ConventionArgs, signal: AbortSignal) {
      const branch = args.branch ?? 'main';
      if (!validBranch(branch)) return failure('invalid_input', 'Provide a valid Git branch name.');
      if (args.path !== undefined && !validPath(args.path)) {
        return failure('invalid_input', 'Use a repository-relative path with forward slashes, such as src/reviews.');
      }
      try {
        const repo = await resolveRepo(args.repo, signal);
        const result = await api.conventions(repo.id, branch, signal);
        const query = args.query?.trim().toLowerCase() ?? '';
        const filtered = result.successful ? result.findings.filter(row =>
          row.decision === 'accepted' && matchesScope(row.scope, args.path)
          && (row.rule.toLowerCase().includes(query) || row.scope.toLowerCase().includes(query))) : [];
        const scope = ['conventions', repo.id, branch, args.path ?? '', query];
        const page = localPage(filtered, args.limit ?? 10, scope, args.cursor);
        if (!page) return badCursor();
        const rows = page.rows.map(({ item, cursor }) => project({
          rule: item.rule, scope: item.scope,
          references: item.evidence.slice(0, 2).map(ref => {
            // A carried-forward citation can point at an earlier commit than the scan.
            const commit = /^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/([0-9a-f]{40}|[0-9a-f]{64})\//.exec(ref.url)?.[1];
            if (!commit) throw new ApiError(502, 'invalid_response');
            return { commit, path: ref.path, start_line: ref.start_line, end_line: ref.end_line };
          }),
        }, { rule: 800, scope: 480 }, cursor));
        return pageResult({ repo: result.repository, branch, scan_commit: result.successful?.commit ?? null },
          'conventions', rows, page.next);
      } catch (error) {
        return apiFailure(error);
      }
    },

    async get_blast_radius(args: BlastArgs, signal: AbortSignal) {
      try {
        const repo = await resolveRepo(args.repo, signal);
        const pull = await api.pull(repo.id, args.pr, signal);
        const map = await api.blast(pull.id, signal);
        const { changed_symbols, downstream, ...metadata } = map;
        const impacts = new Map(downstream.map(row => [JSON.stringify([row.symbol_file, row.symbol]), row]));
        if (impacts.size !== changed_symbols.length || impacts.size !== downstream.length) {
          throw new ApiError(502, 'invalid_response');
        }
        const symbols = changed_symbols.map((symbol, index) => {
          const key = JSON.stringify([symbol.file, symbol.name]);
          const impact = impacts.get(key);
          if (!impact) throw new ApiError(502, 'invalid_response');
          impacts.delete(key);
          return {
            id: String(index),
            symbol: {
              ...symbol, callers: impact.callers,
              endpoints_affected: impact.endpoints_affected, crons_affected: impact.crons_affected,
            },
          };
        });
        const revision = createHash('sha256').update(JSON.stringify(map)).digest('base64url');
        const page = localPage(symbols, 50, ['blast', repo.id, pull.id, revision], args.cursor);
        if (!page) return badCursor();
        return pageResult({ repo: repo.full_name, pr: args.pr, ...metadata }, 'symbols',
          page.rows.map(({ item, cursor }) => project(item.symbol, {}, cursor)), page.next);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          return failure('pr_not_found', 'Pull request not found. Check the PR number or import it in DevDigest Studio.');
        }
        return apiFailure(error);
      }
    },
  };
}

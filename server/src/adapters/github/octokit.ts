import { Octokit } from 'octokit';
import type {
  GitHubClient,
  RepoRef,
  PrMeta,
  PrDetail,
  PrFile,
  PrStatus,
  GitHubReviewPayload,
  CreateReviewCommentInput,
  PrReviewComment,
  OpenPrPayload,
  CommitFilesPayload,
  IssueMeta,
} from '@devdigest/shared';
import { withRetry, withTimeout } from '../../platform/resilience.js';
import { createHash } from 'node:crypto';

const TIMEOUT = 30_000;

function mapStatus(state: string, merged: boolean | undefined): PrStatus {
  if (merged) return 'merged';
  if (state === 'closed') return 'closed';
  return 'open';
}

function fileStatus(status: string): PrFile['status'] {
  switch (status) {
    case 'added': case 'modified': case 'removed': case 'renamed':
    case 'copied': case 'changed': case 'unchanged': return status;
    default: return null;
  }
}

/**
 * GitHubClient over Octokit REST — thin. PAT auth (fine-grained).
 * Reads PR list/detail/files/commits/issue; posts reviews; opens PRs.
 */
export class OctokitGitHubClient implements GitHubClient {
  private octokit: Octokit;

  constructor(token: string) {
    this.token = token;
    this.octokit = new Octokit({ auth: token });
  }

  private token: string;

  async getCiBranchSha(repo: RepoRef, branch: string): Promise<string> {
    const { data } = await this.octokit.rest.git.getRef({ owner: repo.owner, repo: repo.name, ref: `heads/${branch}` });
    return data.object.sha;
  }

  async listCiWorkflowRuns(repo: RepoRef) {
    const { data } = await this.octokit.rest.actions.listWorkflowRunsForRepo({
      owner: repo.owner, repo: repo.name, per_page: 100,
    });
    return data.workflow_runs.filter((run) => run.path === '.github/workflows/devdigest-review.yml').map((run) => ({
      id: run.id, attempt: run.run_attempt, event: run.event, status: run.status,
      conclusion: run.conclusion, url: run.html_url, createdAt: run.created_at,
      pulls: (run.pull_requests ?? []).map((pr) => ({
        number: pr.number, baseBranch: pr.base.ref, baseSha: pr.base.sha, headSha: pr.head.sha,
      })),
      sameRepo: run.head_repository?.full_name === `${repo.owner}/${repo.name}`,
      workflowPath: run.path, headSha: run.head_sha,
    }));
  }

  async listCiJobs(repo: RepoRef, runId: number, attempt: number) {
    const { data } = await this.octokit.rest.actions.listJobsForWorkflowRunAttempt({
      owner: repo.owner, repo: repo.name, run_id: runId, attempt_number: attempt, per_page: 100,
    });
    return data.jobs.map((job) => ({ id: job.id, name: job.name, conclusion: job.conclusion,
      url: job.html_url, startedAt: job.started_at, completedAt: job.completed_at }));
  }

  async getCiJobLogs(repo: RepoRef, jobId: number): Promise<string> {
    const url = `https://api.github.com/repos/${repo.owner}/${repo.name}/actions/jobs/${jobId}/logs`;
    const redirect = await fetch(url, { headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, redirect: 'manual' });
    const location = redirect.headers.get('location');
    if (!location) throw new Error(`GitHub did not return job logs (${redirect.status})`);
    const response = await fetch(location);
    if (!response.ok) throw new Error(`Could not download GitHub job logs (${response.status})`);
    return response.text();
  }

  async listPullRequests(repo: RepoRef): Promise<PrMeta[]> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          // Fetch open + recently merged/closed (most-recently-updated first) so
          // the list shows which PRs are merged vs still open — not just open.
          const res = await this.octokit.rest.pulls.list({
            owner: repo.owner,
            repo: repo.name,
            state: 'all',
            sort: 'updated',
            direction: 'desc',
            per_page: 50,
          });
          return res.data.map((pr) => ({
            number: pr.number,
            title: pr.title,
            author: pr.user?.login ?? 'unknown',
            branch: pr.head.ref,
            base: pr.base.ref,
            base_sha: pr.base.sha,
            head_sha: pr.head.sha,
            additions: 0,
            deletions: 0,
            files_count: 0, // not present on the list payload; populated by getPullRequest
            status: mapStatus(pr.state, Boolean(pr.merged_at)) as PrStatus,
            opened_at: pr.created_at,
            updated_at: pr.updated_at,
          }));
        })(),
        TIMEOUT,
      ),
    );
  }

  async getPullRequest(repo: RepoRef, n: number): Promise<PrDetail> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const { data: pr } = await this.octokit.rest.pulls.get({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
          });
          const { data: files } = await this.octokit.rest.pulls.listFiles({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
            per_page: 100,
          });
          const { data: commits } = await this.octokit.rest.pulls.listCommits({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
            per_page: 100,
          });
          // The files endpoint follows the live PR. Bracket it with revision reads.
          const { data: confirmed } = await this.octokit.rest.pulls.get({
            owner: repo.owner, repo: repo.name, pull_number: n,
          });
          if (confirmed.base.sha !== pr.base.sha || confirmed.head.sha !== pr.head.sha) {
            throw new Error('Pull request changed during file fetch');
          }
          const linkedIssue = await this.resolveLinkedIssue(repo, pr.body ?? '');
          return {
            number: pr.number,
            title: pr.title,
            author: pr.user?.login ?? 'unknown',
            branch: pr.head.ref,
            base: pr.base.ref,
            base_sha: pr.base.sha,
            head_sha: pr.head.sha,
            file_snapshot_verified: true,
            additions: pr.additions,
            deletions: pr.deletions,
            files_count: pr.changed_files,
            status: mapStatus(pr.state, Boolean(pr.merged_at)) as PrStatus,
            opened_at: pr.created_at,
            updated_at: pr.updated_at,
            body: pr.body,
            files: files.map((f) => {
              const status = fileStatus(f.status);
              const headRepo = pr.head.repo;
              // GitHub's deleted-file blob can be at the merge base. Use it
              // only when its URL identifies the captured PR base itself.
              const basePath = `https://github.com/${repo.owner}/${repo.name}/blob/${pr.base.sha}/`;
              const blob = status === 'removed'
                ? f.blob_url.startsWith(basePath)
                  ? { owner: repo.owner, repo: repo.name, revision: pr.base.sha } : null
                : status && headRepo
                  ? { owner: headRepo.owner.login, repo: headRepo.name, revision: pr.head.sha } : null;
              return { path: f.filename, additions: f.additions, deletions: f.deletions, patch: f.patch, status, blob };
            }),
            commits: commits.map((c) => ({
              sha: c.sha,
              message: c.commit.message,
              author: c.commit.author?.name ?? c.author?.login ?? 'unknown',
              committed_at: c.commit.author?.date,
            })),
            linked_issue: linkedIssue,
          };
        })(),
        TIMEOUT,
      ),
    );
  }

  /** linked issue via regex on PR body (#123 / closes #123). */
  private async resolveLinkedIssue(repo: RepoRef, body: string): Promise<IssueMeta | undefined> {
    const m = body.match(/(?:closes|fixes|resolves)?\s*#(\d+)/i);
    if (!m?.[1]) return undefined;
    try {
      return await this.getIssue(repo, Number(m[1]));
    } catch {
      return undefined;
    }
  }

  async postReview(
    repo: RepoRef,
    n: number,
    review: GitHubReviewPayload,
  ): Promise<{ id: string }> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.pulls.createReview({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
            body: review.body,
            event: review.event,
            comments: review.comments?.map((c) => ({
              path: c.path,
              line: c.line,
              body: c.body,
            })),
          });
          return { id: String(res.data.id) };
        })(),
        TIMEOUT,
      ),
    );
  }

  /** Shape an Octokit review-comment payload into our DTO. */
  private mapReviewComment(c: {
    id: number;
    path: string;
    line?: number | null;
    original_line?: number | null;
    side?: string | null;
    body: string;
    user: { login: string } | null;
    created_at: string;
    html_url: string;
    in_reply_to_id?: number;
  }): PrReviewComment {
    return {
      id: c.id,
      path: c.path,
      line: c.line ?? null,
      original_line: c.original_line ?? null,
      side: c.side === 'LEFT' ? 'LEFT' : 'RIGHT',
      body: c.body,
      user: c.user?.login ?? 'unknown',
      created_at: c.created_at,
      html_url: c.html_url,
      in_reply_to_id: c.in_reply_to_id ?? null,
      // GitHub drops `line` when the comment can no longer be placed on the diff.
      is_outdated: c.line == null,
    };
  }

  async listReviewComments(repo: RepoRef, n: number): Promise<PrReviewComment[]> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.pulls.listReviewComments({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
            per_page: 100,
          });
          return res.data.map((c) => this.mapReviewComment(c));
        })(),
        TIMEOUT,
      ),
    );
  }

  async createReviewComment(
    repo: RepoRef,
    n: number,
    input: CreateReviewCommentInput,
  ): Promise<PrReviewComment> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          if (input.inReplyTo != null) {
            const res = await this.octokit.rest.pulls.createReplyForReviewComment({
              owner: repo.owner,
              repo: repo.name,
              pull_number: n,
              comment_id: input.inReplyTo,
              body: input.body,
            });
            return this.mapReviewComment(res.data);
          }
          const res = await this.octokit.rest.pulls.createReviewComment({
            owner: repo.owner,
            repo: repo.name,
            pull_number: n,
            commit_id: input.commitId,
            path: input.path,
            line: input.line,
            side: input.side ?? 'RIGHT',
            body: input.body,
          });
          return this.mapReviewComment(res.data);
        })(),
        TIMEOUT,
      ),
    );
  }

  async openPullRequest(repo: RepoRef, payload: OpenPrPayload): Promise<{ url: string }> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.pulls.create({
            owner: repo.owner,
            repo: repo.name,
            title: payload.title,
            head: payload.head,
            base: payload.base,
            body: payload.body,
          });
          return { url: res.data.html_url };
        })(),
        TIMEOUT,
      ),
    );
  }

  async commitFiles(
    repo: RepoRef,
    payload: CommitFilesPayload,
  ): Promise<{ branch: string }> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const owner = repo.owner;
          const name = repo.name;
          const g = this.octokit.rest.git;

          // Parent commit: the target branch if it already exists, else the base.
          let parentSha: string;
          let branchExists = false;
          try {
            const ref = await g.getRef({ owner, repo: name, ref: `heads/${payload.branch}` });
            parentSha = ref.data.object.sha;
            branchExists = true;
          } catch {
            const baseRef = await g.getRef({ owner, repo: name, ref: `heads/${payload.base}` });
            parentSha = baseRef.data.object.sha;
          }

          // New tree layered on the parent's tree (so unrelated files are kept).
          const parentCommit = await g.getCommit({ owner, repo: name, commit_sha: parentSha });
          const tree = await g.createTree({
            owner,
            repo: name,
            base_tree: parentCommit.data.tree.sha,
            tree: payload.files.map((f) => ({
              path: f.path,
              mode: '100644',
              type: 'blob',
              content: f.contents,
            })),
          });

          const commit = await g.createCommit({
            owner,
            repo: name,
            message: payload.message,
            tree: tree.data.sha,
            parents: [parentSha],
          });

          if (branchExists) {
            await g.updateRef({
              owner,
              repo: name,
              ref: `heads/${payload.branch}`,
              sha: commit.data.sha,
              force: true,
            });
          } else {
            await g.createRef({
              owner,
              repo: name,
              ref: `refs/heads/${payload.branch}`,
              sha: commit.data.sha,
            });
          }
          return { branch: payload.branch };
        })(),
        TIMEOUT,
      ),
    );
  }

  /** CI-specific atomic publish. It never force-updates an existing branch. */
  async commitCiFiles(repo: RepoRef, payload: CommitFilesPayload): Promise<{ branch: string; unchanged?: boolean }> {
    return withRetry(() => withTimeout((async () => {
      const { owner, name } = repo;
      const git = this.octokit.rest.git;
      let parentSha: string;
      let branchExists = false;
      try {
        const branch = await git.getRef({ owner, repo: name, ref: `heads/${payload.branch}` });
        parentSha = branch.data.object.sha;
        branchExists = true;
      } catch (error) {
        if ((error as { status?: number }).status !== 404) throw error;
        const base = await git.getRef({ owner, repo: name, ref: `heads/${payload.base}` });
        parentSha = base.data.object.sha;
      }
      const parent = await git.getCommit({ owner, repo: name, commit_sha: parentSha });
      if (branchExists) {
        const current = await git.getTree({ owner, repo: name, tree_sha: parent.data.tree.sha, recursive: '1' });
        const blobs = new Map(current.data.tree.filter((entry) => entry.type === 'blob').map((entry) => [entry.path, entry.sha]));
        const alreadyPublished = payload.files.every((file) => {
          const content = Buffer.from(file.contents, 'utf8');
          const expected = createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
          return blobs.get(file.path) === expected;
        });
        if (alreadyPublished) return { branch: payload.branch, unchanged: true };
      }
      const tree = await git.createTree({ owner, repo: name, base_tree: parent.data.tree.sha,
        tree: payload.files.map((file) => ({ path: file.path, mode: '100644', type: 'blob', content: file.contents })) });
      const commit = await git.createCommit({ owner, repo: name, message: payload.message,
        tree: tree.data.sha, parents: [parentSha] });
      if (branchExists) {
        await git.updateRef({ owner, repo: name, ref: `heads/${payload.branch}`, sha: commit.data.sha, force: false });
      } else {
        await git.createRef({ owner, repo: name, ref: `refs/heads/${payload.branch}`, sha: commit.data.sha });
      }
      return { branch: payload.branch };
    })(), TIMEOUT));
  }

  async findOpenPr(repo: RepoRef, branch: string): Promise<{ url: string } | null> {
    return withRetry(() =>
      withTimeout(
        (async () => {
          const res = await this.octokit.rest.pulls.list({
            owner: repo.owner,
            repo: repo.name,
            state: 'open',
            head: `${repo.owner}:${branch}`,
            per_page: 1,
          });
          const pr = res.data[0];
          return pr ? { url: pr.html_url } : null;
        })(),
        TIMEOUT,
      ),
    );
  }

  async getIssue(repo: RepoRef, n: number): Promise<IssueMeta> {
    const res = await withRetry(() =>
      withTimeout(
        this.octokit.rest.issues.get({ owner: repo.owner, repo: repo.name, issue_number: n }),
        TIMEOUT,
      ),
    );
    return {
      number: res.data.number,
      title: res.data.title,
      body: res.data.body,
      state: res.data.state,
    };
  }

  async getDocument(repo: RepoRef, ref: string, path: string, maxBytes: number): Promise<string | null> {
    const { data } = await this.octokit.rest.repos.getContent({
      owner: repo.owner,
      repo: repo.name,
      ref,
      path,
      request: { signal: AbortSignal.timeout(5_000) },
    });
    if (Array.isArray(data) || data.type !== 'file' || data.encoding !== 'base64' || data.size > maxBytes) return null;
    return Buffer.from(data.content, 'base64').toString('utf8');
  }

  async currentLogin(): Promise<string> {
    const res = await withRetry(() =>
      withTimeout(this.octokit.rest.users.getAuthenticated(), TIMEOUT),
    );
    return res.data.login;
  }
}

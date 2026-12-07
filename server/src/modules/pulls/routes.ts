import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { PrCommentInput, type FindingPreview, type PrListItem, PrDetail, PrIntentRecord, SmartDiffResponse, type GitHubClient, type PrReviewComment } from '@devdigest/shared';
import { findingSummariesForPulls } from './finding-previews.js';
import { reviewCostsForPulls } from './latest-run.js';
import { readPullSnapshot, savePullSnapshot } from './snapshot.js';
import { buildSmartDiff } from './smart-diff.js';
import * as t from '../../db/schema.js';
import { getContext } from '../_shared/context.js';
import { IdParams } from '../_shared/schemas.js';
import { AppError, NotFoundError } from '../../platform/errors.js';
import { deriveReviewStatus } from './status.js';
import { findImportedPull } from './imported-pull.js';

/**
 * F1 — pulls module. PR import via Octokit (list + per-PR detail).
 *   GET /repos/:id/pulls → list PRs for a repo (open + recently merged/closed,
 *                          synced from GitHub, persisted). `status` is GitHub's
 *                          merge state (open/merged/closed).
 *   GET /repos/:id/pulls/by-number/:number → imported PR ID, without a refresh
 *   GET /pulls/:id       → full PR detail (diff/files, commits, body, linked issue)
 *
 * Import is idempotent (unique repo_id+number). Review trigger is MANUAL
 * and owned by A2 — this module only imports/reads.
 */
export default async function pullsRoutes(appBase: FastifyInstance) {
  const app = appBase.withTypeProvider<ZodTypeProvider>();
  const { container } = app;

  app.get('/repos/:id/pulls/by-number/:number', {
    schema: {
      params: IdParams.extend({ number: z.coerce.number().int().positive().max(2147483647) }),
      response: { 200: IdParams },
    },
  }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    const pull = await findImportedPull(container.db, workspaceId, req.params.id, req.params.number);
    if (!pull) throw new NotFoundError('Imported pull request not found');
    return pull;
  });

  app.get('/repos/:id/pulls', { schema: { params: IdParams } }, async (req): Promise<PrListItem[]> => {
    const { workspaceId } = await getContext(container, req);
    const [repo] = await container.db
      .select()
      .from(t.repos)
      .where(and(eq(t.repos.workspaceId, workspaceId), eq(t.repos.id, req.params.id)));
    if (!repo) throw new NotFoundError('Repo not found');

    let gh: GitHubClient | null = null;
    try {
      gh = await container.github();
    } catch (err) {
      app.log.warn({ err }, 'GitHub client unavailable (no token / offline); serving persisted PRs');
    }

    // Local-first: sync from GitHub when a token is configured, but never
    // fail the read — already-imported/seeded PRs stay viewable offline.
    if (gh) {
      try {
        const pulls = await gh.listPullRequests({ owner: repo.owner, name: repo.name });
        for (const pr of pulls) {
          await container.db
            .insert(t.pullRequests)
            .values({
              workspaceId,
              repoId: repo.id,
              number: pr.number,
              title: pr.title,
              author: pr.author,
              branch: pr.branch,
              base: pr.base,
              baseSha: pr.base_sha,
              headSha: pr.head_sha,
              additions: pr.additions,
              deletions: pr.deletions,
              filesCount: pr.files_count,
              status: pr.status,
              openedAt: pr.opened_at ? new Date(pr.opened_at) : null,
              updatedAt: pr.updated_at ? new Date(pr.updated_at) : null,
            })
            .onConflictDoUpdate({
              target: [t.pullRequests.repoId, t.pullRequests.number],
              set: {
                title: pr.title,
                base: pr.base,
                ...(pr.base_sha ? { baseSha: pr.base_sha } : {}),
                headSha: pr.head_sha,
                status: pr.status,
                updatedAt: pr.updated_at ? new Date(pr.updated_at) : null,
              },
            });
        }
      } catch (err) {
        app.log.warn({ err }, 'GitHub PR sync skipped (no token / offline); serving persisted PRs');
      }
    }

    const rows = await container.db
      .select()
      .from(t.pullRequests)
      .where(and(eq(t.pullRequests.repoId, repo.id), eq(t.pullRequests.workspaceId, workspaceId)));

    // Diff stats aren't on GitHub's PR-list payload, so freshly-imported PRs
    // land with zeroed size/diff. Backfill them once from the detail endpoint
    // so the list shows real S/M/L + ± counts. Capped per request (each backfill
    // is a detail fetch) — the periodic refetch chips away at any remainder.
    const BACKFILL_LIMIT = 10;
    if (gh) {
      const needStats = rows
        .filter((r) => r.additions === 0 && r.deletions === 0 && r.filesCount === 0)
        .slice(0, BACKFILL_LIMIT);
      for (const r of needStats) {
        try {
          const detail = await gh.getPullRequest({ owner: repo.owner, name: repo.name }, r.number);
          await container.db
            .update(t.pullRequests)
            .set({
              additions: detail.additions,
              deletions: detail.deletions,
              filesCount: detail.files_count,
              ...(detail.base_sha && detail.head_sha === r.headSha && detail.base === r.base ? { baseSha: detail.base_sha } : {}),
            })
            .where(eq(t.pullRequests.id, r.id));
          r.additions = detail.additions;
          r.deletions = detail.deletions;
          r.filesCount = detail.files_count;
          if (detail.base_sha && detail.head_sha === r.headSha && detail.base === r.base) r.baseSha = detail.base_sha;
        } catch (err) {
          app.log.warn({ err, number: r.number }, 'PR diff-stat backfill skipped');
        }
      }
    }

    const prIds = rows.map((r) => r.id);
    const reviewCosts = await reviewCostsForPulls(container.db, workspaceId, prIds);
    const latestScoreByPr = new Map<string, number | null>();
    if (prIds.length > 0) {
      const reviewRows = await container.db
        .select({ prId: t.reviews.prId, score: t.reviews.score })
        .from(t.reviews)
        .where(and(
          inArray(t.reviews.prId, prIds),
          eq(t.reviews.workspaceId, workspaceId),
          eq(t.reviews.kind, 'review'),
        ))
        .orderBy(desc(t.reviews.createdAt), desc(t.reviews.id));
      // Rows are newest-first → first seen per PR is the latest review.
      for (const rv of reviewRows) {
        if (!latestScoreByPr.has(rv.prId)) latestScoreByPr.set(rv.prId, rv.score);
      }
    }

    const findingsByPr = await findingSummariesForPulls(container.db, workspaceId, prIds);

    const now = Date.now();
    return rows.map((r) => {
      return {
        id: r.id,
        number: r.number,
        title: r.title,
        author: r.author,
        branch: r.branch,
        base: r.base,
        base_sha: r.baseSha,
        head_sha: r.headSha,
        additions: r.additions,
        deletions: r.deletions,
        files_count: r.filesCount,
        status: deriveReviewStatus({
          ghStatus: r.status,
          lastReviewedSha: r.lastReviewedSha,
          headSha: r.headSha,
          updatedAt: r.updatedAt,
          now,
        }),
        opened_at: r.openedAt?.toISOString() ?? null,
        updated_at: r.updatedAt?.toISOString() ?? null,
        score: latestScoreByPr.get(r.id) ?? null,
        findings_summary: findingsByPr.get(r.id) ?? null,
        review_cost: reviewCosts.get(r.id) ?? null,
      };
    });
  });

  app.get('/pulls/:id/intent', { schema: { params: IdParams, response: { 200: PrIntentRecord.nullable() } } }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return container.intent.get(workspaceId, req.params.id);
  });

  app.post('/pulls/:id/intent', {
    schema: { params: IdParams, response: { 200: PrIntentRecord } },
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    return container.intent.refresh(workspaceId, req.params.id, (message, data) =>
      req.log.info({ prId: req.params.id, ...data }, message),
    );
  });

  app.get('/pulls/:id/findings', { schema: { params: IdParams } }, async (req): Promise<FindingPreview[]> => {
    const { workspaceId } = await getContext(container, req);
    const { id } = req.params;
    const [pr] = await container.db
      .select({ id: t.pullRequests.id })
      .from(t.pullRequests)
      .where(and(eq(t.pullRequests.id, id), eq(t.pullRequests.workspaceId, workspaceId)));
    if (!pr) throw new NotFoundError('Pull request not found');

    const summaries = await findingSummariesForPulls(container.db, workspaceId, [id], 'all');
    return summaries.get(id)?.preview ?? [];
  });

  async function loadPullDetail(workspaceId: string, prId: string): Promise<PrDetail> {
    const [pr] = await container.db
      .select()
      .from(t.pullRequests)
      .where(
        and(eq(t.pullRequests.workspaceId, workspaceId), eq(t.pullRequests.id, prId)),
      );
    if (!pr) throw new NotFoundError('Pull request not found');
    const [repo] = await container.db
      .select()
      .from(t.repos)
      .where(and(eq(t.repos.id, pr.repoId), eq(t.repos.workspaceId, workspaceId)));
    if (!repo) throw new NotFoundError('Repo not found');

    try {
      const gh = await container.github();
      const detail = PrDetail.parse(await gh.getPullRequest({ owner: repo.owner, name: repo.name }, pr.number));
      if (await savePullSnapshot(container.db, workspaceId, pr.id, detail)) {
        return { ...detail, id: pr.id };
      }
    } catch {
      app.log.warn('PR detail refresh failed. Reading the persisted snapshot.');
    }

    const snapshot = await readPullSnapshot(container.db, workspaceId, pr.id);
    if (!snapshot) throw new NotFoundError('Pull request not found');
    return snapshot;
  }

  app.get('/pulls/:id', { schema: { params: IdParams } }, async (req): Promise<PrDetail> => {
    const { workspaceId } = await getContext(container, req);
    return loadPullDetail(workspaceId, req.params.id);
  });

  app.get('/pulls/:id/smart-diff', {
    schema: { params: IdParams, response: { 200: SmartDiffResponse } },
  }, async (req) => {
    const { workspaceId } = await getContext(container, req);
    const { id } = req.params;
    const snapshot = await readPullSnapshot(container.db, workspaceId, id);
    if (!snapshot) throw new NotFoundError('Pull request not found');

    // The studio fetches PR detail first. A direct call can populate an empty snapshot.
    const detail = snapshot.files.length > 0 ? snapshot : await loadPullDetail(workspaceId, id);
    const reviews = await container.reviewRepo.reviewsForPull(workspaceId, id);
    return buildSmartDiff(detail, reviews.flatMap(({ findings }) => findings));
  });

  // ---- Inline review comments (Files changed tab) -------------------------
  // Proxied live to GitHub (no local persistence): GET reflects existing PR
  // comments; POST creates one immediately. Keeps the tab in lock-step with
  // GitHub and avoids a stale local mirror.
  async function resolvePrAndRepo(id: string, workspaceId: string) {
    const [pr] = await container.db
      .select()
      .from(t.pullRequests)
      .where(and(eq(t.pullRequests.workspaceId, workspaceId), eq(t.pullRequests.id, id)));
    if (!pr) throw new NotFoundError('Pull request not found');
    const [repo] = await container.db.select().from(t.repos).where(eq(t.repos.id, pr.repoId));
    if (!repo) throw new NotFoundError('Repo not found');
    return { pr, repo };
  }

  app.get(
    '/pulls/:id/comments',
    { schema: { params: IdParams } },
    async (req): Promise<PrReviewComment[]> => {
      const { workspaceId } = await getContext(container, req);
      const { pr, repo } = await resolvePrAndRepo(req.params.id, workspaceId);
      let gh: GitHubClient;
      try {
        gh = await container.github();
      } catch (err) {
        app.log.warn({ err }, 'GitHub client unavailable; serving no PR comments');
        return [];
      }
      try {
        return await gh.listReviewComments({ owner: repo.owner, name: repo.name }, pr.number);
      } catch (err) {
        app.log.warn({ err }, 'GitHub review-comments fetch skipped (offline / error)');
        return [];
      }
    },
  );

  app.post(
    '/pulls/:id/comments',
    { schema: { params: IdParams, body: PrCommentInput } },
    async (req): Promise<PrReviewComment> => {
      const { workspaceId } = await getContext(container, req);
      const { pr, repo } = await resolvePrAndRepo(req.params.id, workspaceId);
      const input = req.body;
      let gh: GitHubClient;
      try {
        gh = await container.github();
      } catch {
        throw new AppError(
          'github_unavailable',
          'Connect a GitHub token to post comments.',
          400,
        );
      }
      try {
        return await gh.createReviewComment({ owner: repo.owner, name: repo.name }, pr.number, {
          commitId: pr.headSha,
          path: input.path,
          line: input.line,
          ...(input.side ? { side: input.side } : {}),
          body: input.body,
          ...(input.in_reply_to != null ? { inReplyTo: input.in_reply_to } : {}),
        });
      } catch (err) {
        // GitHub rejects comments on lines outside the diff / on closed PRs (422).
        const msg = err instanceof Error ? err.message : 'Failed to post the comment to GitHub.';
        throw new AppError('github_comment_failed', msg, 400, { cause: String(err) });
      }
    },
  );
}

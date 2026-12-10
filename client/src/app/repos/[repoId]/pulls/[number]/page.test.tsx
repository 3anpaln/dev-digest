import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type { BlastRadiusResponse, PrBriefResponse, PrDetail } from "@devdigest/shared";
import blast from "../../../../../../messages/en/blast.json";
import prReview from "../../../../../../messages/en/prReview.json";
import shell from "../../../../../../messages/en/shell.json";
import brief from "../../../../../../messages/en/brief.json";
import PRDetailPage from "./page";

vi.mock("next/navigation", () => ({
  useParams: () => ({ repoId: "repo-id", number: "42" }),
  usePathname: () => "/repos/repo-id/pulls/42",
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("renders saved Intent and Blast radius inside one PR Brief alongside the PR description", async () => {
  const description = "Show the latest review status.";
  const pr: PrDetail = {
    id: "pr-id",
    number: 42,
    title: "Update the dashboard",
    body: description,
    author: "Dana",
    branch: "dashboard",
    base: "main",
    base_sha: "b".repeat(40),
    head_sha: "a".repeat(40),
    additions: 0,
    deletions: 0,
    files_count: 0,
    status: "open",
    files: [],
    commits: [],
  };
  const impact: BlastRadiusResponse = {
    changed_symbols: [],
    downstream: [],
    summary: "No downstream impact",
    counts: { symbols: 0, callers: 0, endpoints: 0, crons: 0 },
    index_status: "full",
    degraded: false,
    reason: null,
    indexed_sha: pr.head_sha,
    pr_files_complete: true,
  };
  const responses: Record<string, unknown> = {
    "/repos/repo-id/pulls": [{ ...pr, review_cost: null }],
    "/pulls/pr-id": pr,
    "/pulls/pr-id/brief": {
      revision: { base_sha: pr.base_sha!, head_sha: pr.head_sha },
      generation: { status: "idle" },
      brief: {
        base_sha: pr.base_sha!, head_sha: pr.head_sha, summary: "Update the dashboard.",
        intent: { summary: "Show current review status.", in_scope: [], out_of_scope: [] },
        blast: impact, risks: { risks: [] }, history: { history: [] }, review_focus: [], attribution: [], risk_targets: [],
        evidence: { intent: "available", blast: "available", attachments: "missing", files: "available", description: "available" },
      },
    } satisfies PrBriefResponse,
    "/pulls/pr-id/runs/active": [],
    "/pulls/pr-id/runs": [],
    "/pulls/pr-id/reviews": [],
    "/agents": [],
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const path = new URL(url).pathname;
    return Object.hasOwn(responses, path) ? Response.json(responses[path]) : new Response(null, { status: 404 });
  }));
  const consoleError = vi.spyOn(console, "error");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ blast, brief, prReview, shell }}>
        <PRDetailPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );

  expect(await screen.findByText("No downstream callers found for this pull request.")).toBeVisible();
  expect(screen.getAllByRole("heading", { name: "PR Brief" })).toHaveLength(1);
  expect(screen.getByRole("heading", { name: "Intent" })).toBeVisible();
  expect(screen.getByText(description)).toBeVisible();
  expect(consoleError.mock.calls.map(([message]) => message)).not.toContainEqual(
    expect.stringContaining("Encountered two children with the same key"),
  );
});

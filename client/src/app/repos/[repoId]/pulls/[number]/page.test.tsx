import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type { BlastRadiusResponse, PrDetail } from "@devdigest/shared";
import blast from "../../../../../../messages/en/blast.json";
import prReview from "../../../../../../messages/en/prReview.json";
import shell from "../../../../../../messages/en/shell.json";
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

it("renders Intent alongside the PR overview without duplicate React keys", async () => {
  const description = "Show the latest review status.";
  const pr: PrDetail = {
    id: "pr-id",
    number: 42,
    title: "Update the dashboard",
    body: description,
    author: "Dana",
    branch: "dashboard",
    base: "main",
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
    "/pulls/pr-id/intent": null,
    "/pulls/pr-id/blast": impact,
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
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ blast, prReview, shell }}>
        <PRDetailPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );

  expect(await screen.findByText("No downstream callers found for this pull request.")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Intent" })).toBeVisible();
  expect(screen.getByText(description)).toBeVisible();
  expect(consoleError.mock.calls.map(([message]) => message)).not.toContainEqual(
    expect.stringContaining("Encountered two children with the same key"),
  );
});

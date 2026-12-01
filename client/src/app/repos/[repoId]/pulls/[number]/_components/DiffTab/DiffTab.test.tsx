import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type { FindingRecord, PrFile, PrReviewComment, SmartDiffResponse } from "@devdigest/shared";
import prReview from "../../../../../../../../messages/en/prReview.json";
import shell from "../../../../../../../../messages/en/shell.json";
import { usePrReviews } from "@/lib/hooks/reviews";
import { DiffTab } from "./DiffTab";

const core: PrFile = {
  path: "src/payments.ts",
  additions: 3,
  deletions: 1,
  patch: "@@ -30,2 +10,4 @@\n-deleted row\n+first row\n+target row\n+last row\n context row",
};
const lock: PrFile = { path: "pnpm-lock.yaml", additions: 1, deletions: 0, patch: null };
const files = [lock, core];
const first: FindingRecord = {
  id: "f1",
  review_id: "review-1",
  file: core.path,
  start_line: 11,
  end_line: 12,
  severity: "WARNING",
  category: "bug",
  title: "Check the payment total",
  rationale: "Compare the total before submitting.",
  suggestion: "Validate the amount.",
  confidence: 0.9,
  accepted_at: null,
  dismissed_at: null,
};
const second: FindingRecord = { ...first, id: "f2", title: "Add a guard", severity: "SUGGESTION" };
const outside: FindingRecord = { ...first, id: "f3", title: "Finding on a deleted row", start_line: 30, end_line: 30 };
const absentPatch: FindingRecord = { ...first, id: "f4", file: lock.path, title: "Inspect the lockfile" };
const grouping: SmartDiffResponse = {
  groups: [
    { role: "core", files: [{ path: core.path, additions: 3, deletions: 1, finding_lines: [11, 30] }] },
    { role: "boilerplate", files: [{ path: lock.path, additions: 1, deletions: 0, finding_lines: [11] }] },
  ],
  split_suggestion: { too_big: false, total_lines: 5, proposed_splits: [] },
};
const comment: PrReviewComment = {
  id: 1,
  path: core.path,
  line: 11,
  original_line: 11,
  side: "RIGHT",
  body: "A GitHub review comment",
  user: "reviewer",
  created_at: "2026-11-29T00:00:00Z",
  html_url: "https://github.com/example/repo/pull/1#discussion_r1",
  in_reply_to_id: null,
  is_outdated: false,
};

function LoadedDiff() {
  const { data } = usePrReviews("pr-1");
  return <DiffTab prId="pr-1" filesCount={2} files={files} revision="head-1" findings={data?.flatMap((r) => r.findings) ?? []} canComment />;
}

function renderDiff() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={{ prReview, shell }}>
        <LoadedDiff />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("groups files, anchors findings on the right side, and updates their persisted state alongside GitHub comments", async () => {
  const date = "2026-11-29T00:00:00Z";
  let findings = [first, second, outside, absentPatch];
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    requests.push(path);
    switch (path) {
      case "/pulls/pr-1/smart-diff": return Response.json(grouping);
      case "/pulls/pr-1/reviews": return Response.json([{ findings }]);
      case "/pulls/pr-1/comments": return Response.json([comment]);
      case "/findings/f1/accept":
        findings = findings.map((f) => f.id === "f1" ? { ...f, accepted_at: date } : f);
        return Response.json({ finding: findings[0] });
      case "/findings/f2/dismiss":
        findings = findings.map((f) => f.id === "f2" ? { ...f, dismissed_at: date } : f);
        return Response.json({ finding: findings[1] });
      default: throw new Error(`Unexpected request ${path}`);
    }
  });
  renderDiff();
  const coreGroup = await screen.findByRole("button", { name: "Core logic 1 file with findings 1 file" });
  const boilerplateGroup = screen.getByRole("button", { name: "Boilerplate 1 file with findings 1 file" });
  expect(coreGroup.compareDocumentPosition(boilerplateGroup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(coreGroup).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(coreGroup);

  const file = screen.getByRole("button", { name: /src\/payments.ts/ });
  expect(within(file).getByRole("img", { name: "File has findings" })).toBeVisible();
  const codeRow = screen.getByText("target row").parentElement!;
  const inlineRow = codeRow.parentElement!;
  expect(within(codeRow).getByText(/^warning$/i)).toBeVisible();
  expect(within(inlineRow).getByText(first.title)).toBeVisible();
  expect(within(inlineRow).getByText(second.title)).toBeVisible();
  expect(within(inlineRow).queryByText(outside.title)).not.toBeInTheDocument();
  expect(screen.getByText("Findings outside the displayed diff")).toBeVisible();
  expect(screen.getByText(outside.title)).toBeVisible();

  expect(screen.queryByText(comment.body)).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "Show comments (1)" }));
  expect(within(inlineRow).getByText(comment.body)).toBeVisible();
  fireEvent.click(within(inlineRow).getAllByRole("button", { name: "Accept" })[0]!);
  expect(await within(inlineRow).findByText("accepted")).toBeVisible();
  fireEvent.click(within(inlineRow).getAllByRole("button", { name: "Dismiss" })[1]!);
  expect(await within(inlineRow).findByText("dismissed")).toBeVisible();

  fireEvent.click(file);
  expect(within(file).getByRole("img", { name: "File has findings" })).toBeVisible();
  expect(screen.queryByText(first.title)).not.toBeInTheDocument();
  fireEvent.click(boilerplateGroup);
  expect(screen.getByText(absentPatch.title)).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Original order" }));
  const originalLock = screen.getByRole("button", { name: /pnpm-lock.yaml/ });
  const originalCore = screen.getByRole("button", { name: /src\/payments.ts/ });
  expect(originalLock.compareDocumentPosition(originalCore) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText(first.title)).toBeVisible();
  expect(requests.filter((path) => path === "/pulls/pr-1/reviews")).toHaveLength(3);
});

it("keeps every file reviewable when the grouping response is incomplete", async () => {
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/smart-diff")
    ? { ...grouping, groups: [grouping.groups[0]] }
    : []));
  renderDiff();
  expect(await screen.findByText("Smart order is unavailable. Showing original order.")).toBeVisible();
  expect(screen.getByRole("button", { name: /pnpm-lock.yaml/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /src\/payments.ts/ })).toBeVisible();
});

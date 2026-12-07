import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type { FindingRecord, PrFile, PrReviewComment, SmartDiffResponse } from "@devdigest/shared";
import prReview from "../../../../../../../../messages/en/prReview.json";
import shell from "../../../../../../../../messages/en/shell.json";
import brief from "../../../../../../../../messages/en/brief.json";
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

function LoadedDiff({ displayedFiles }: { displayedFiles: PrFile[] }) {
  const { data } = usePrReviews("pr-1");
  return <DiffTab prId="pr-1" filesCount={displayedFiles.length} files={displayedFiles} revision="head-1" findings={data?.flatMap((r) => r.findings) ?? []} canComment />;
}

function renderDiff(displayedFiles = files) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={{ prReview, shell, brief }}>
        <LoadedDiff displayedFiles={displayedFiles} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return client;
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
  expect(coreGroup).toHaveAttribute("aria-expanded", "true");
  expect(boilerplateGroup).toHaveAttribute("aria-expanded", "true");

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
  const lockHeader = screen.getByRole("button", { name: /pnpm-lock.yaml/ });
  expect(lockHeader).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(lockHeader);
  expect(screen.getByText(absentPatch.title)).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Original order" }));
  const originalLock = screen.getByRole("button", { name: /pnpm-lock.yaml/ });
  const originalCore = screen.getByRole("button", { name: /src\/payments.ts/ });
  expect(originalLock.compareDocumentPosition(originalCore) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText(first.title)).toBeVisible();
  expect(requests.filter((path) => path === "/pulls/pr-1/reviews")).toHaveLength(3);
});

it("opens groups when findings arrive and prioritizes blockers without disturbing original order", async () => {
  const plain = { ...core, path: "src/plain.ts", patch: null };
  const warningA = { ...core, path: "src/z-warning.ts", patch: null };
  const warningB = { ...core, path: "src/a-warning.ts", patch: null };
  const suggestion = { ...core, path: "src/suggestion.ts", patch: null };
  const docs = { ...core, path: "docs/guide.md", patch: null };
  const wiring = { ...core, path: "src/index.ts", patch: null };
  const largeLock = { ...lock, additions: 300 };
  const coreFiles = [plain, warningA, suggestion, warningB, { ...core, additions: 201 }];
  const displayedFiles = [largeLock, ...coreFiles, docs, wiring];
  const groupFor = (role: SmartDiffResponse["groups"][number]["role"], roleFiles: PrFile[]) => ({
    role,
    files: roleFiles.map(({ path, additions, deletions }) => ({ path, additions, deletions, finding_lines: [] })),
  });
  let loadedFindings: FindingRecord[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/smart-diff")) {
      return Response.json({
        ...grouping,
        groups: [groupFor("core", coreFiles), groupFor("wiring", [wiring]), groupFor("docs", [docs]), groupFor("boilerplate", [largeLock])],
      });
    }
    return Response.json(path.endsWith("/reviews") ? [{ findings: loadedFindings }] : []);
  });
  const client = renderDiff(displayedFiles);
  const coreGroup = await screen.findByRole("button", { name: "Core logic 5 files" });
  expect(coreGroup).toHaveAttribute("aria-expanded", "false");

  loadedFindings = [
    second,
    first,
    { ...first, id: "blocker", title: "Block the payment", severity: "CRITICAL", dismissed_at: "2026-12-04" },
    { ...first, id: "extra-warning", title: "Another warning" },
    { ...first, id: "warning-a", file: warningA.path, accepted_at: "2026-12-04" },
    { ...first, id: "warning-b", file: warningB.path },
    { ...second, id: "suggestion", file: suggestion.path },
    { ...first, id: "docs", file: docs.path },
    { ...absentPatch, severity: "CRITICAL" },
  ];
  const refreshFindings = () => act(async () => { await client.invalidateQueries({ queryKey: ["reviews", "pr-1"] }); });
  await refreshFindings();
  expect(await screen.findByRole("button", { name: "Core logic 4 files with findings 5 files" })).toBe(coreGroup);

  const fileHeader = (path: string) => screen.getByRole("button", { name: new RegExp(path.replaceAll(".", "\\.")) });
  const expectFileOrder = (orderedFiles: PrFile[]) => {
    for (const [index, file] of orderedFiles.slice(1).entries()) {
      expect(fileHeader(orderedFiles[index]!.path).compareDocumentPosition(fileHeader(file.path)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  };
  expect(coreGroup).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("button", { name: "Wiring 1 file" })).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("button", { name: "Docs 1 file with findings 1 file" })).toHaveAttribute("aria-expanded", "true");
  expect(fileHeader(docs.path)).toHaveAttribute("aria-expanded", "false");
  expect(fileHeader(largeLock.path)).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText(absentPatch.title)).toBeVisible();

  const coreCategory = within(screen.getByRole("group", { name: "Core logic" }));
  const findingsSection = coreCategory.getByRole("button", { name: /^Findings 4 files/ });
  const otherFilesSection = coreCategory.getByRole("button", { name: "Other files 1 file" });
  expect(findingsSection).toHaveAttribute("aria-expanded", "true");
  expect(otherFilesSection).toHaveAttribute("aria-expanded", "false");
  expect(coreCategory.queryByRole("button", { name: /src\/plain.ts/ })).not.toBeInTheDocument();
  fireEvent.click(otherFilesSection);
  expectFileOrder([core, warningA, warningB, suggestion, plain, docs, largeLock]);

  const docsCategory = within(screen.getByRole("group", { name: "Docs" }));
  const docsFindings = docsCategory.getByRole("button", { name: /^Findings 1 file/ });
  expect(within(docsFindings).getAllByRole("img").map((badge) => badge.getAttribute("aria-label"))).toEqual(["1 warning"]);
  const wiringCategory = within(screen.getByRole("group", { name: "Wiring" }));
  fireEvent.click(wiringCategory.getByRole("button", { name: "Wiring 1 file" }));
  expect(fileHeader(wiring.path)).toBeVisible();
  expect(wiringCategory.queryByRole("button", { name: /^(Findings|Other files)/ })).not.toBeInTheDocument();

  const codeRow = screen.getByText("target row").parentElement!;
  const annotatedLine = within(codeRow.parentElement!);
  for (const finding of loadedFindings.slice(0, 4)) {
    fireEvent.click(annotatedLine.getByRole("button", { name: new RegExp(finding.title) }));
  }
  expect(annotatedLine.queryByText(first.rationale)).not.toBeInTheDocument();
  const badges = within(codeRow).getAllByText(/^(blocker|warning|suggestion)$/i);
  expect(badges.map((badge) => badge.textContent)).toEqual(["Blocker", "Warning", "Suggestion"]);

  fireEvent.click(findingsSection);
  expect(findingsSection).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText("target row")).not.toBeInTheDocument();
  expect(within(findingsSection).getAllByRole("img").map((badge) => badge.getAttribute("aria-label")))
    .toEqual(["1 blocker", "4 warnings", "2 suggestions"]);
  fireEvent.click(coreGroup);
  fireEvent.click(fileHeader(largeLock.path));
  loadedFindings = [...loadedFindings, { ...first, id: "new", file: plain.path }];
  await refreshFindings();
  expect(await screen.findByRole("button", { name: "Core logic 5 files with findings 5 files" })).toBe(coreGroup);
  expect(coreGroup).toHaveAttribute("aria-expanded", "false");
  expect(fileHeader(largeLock.path)).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(coreGroup);
  const updatedFindingsSection = coreCategory.getByRole("button", { name: /^Findings 5 files/ });
  expect(updatedFindingsSection).toHaveAttribute("aria-expanded", "false");
  expect(within(updatedFindingsSection).getByRole("img", { name: "5 warnings" })).toBeVisible();
  expect(coreCategory.queryByRole("button", { name: /^Other files/ })).not.toBeInTheDocument();
  fireEvent.click(updatedFindingsSection);
  expect(fileHeader(plain.path)).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Original order" }));
  expect(screen.queryByRole("button", { name: /^Findings \d+ files?/ })).not.toBeInTheDocument();
  expectFileOrder(displayedFiles);
});

it("keeps every file reviewable when the grouping response is incomplete", async () => {
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/smart-diff")
    ? { ...grouping, groups: [grouping.groups[0]] }
    : []));
  renderDiff();
  expect(await screen.findByText("Smart order is unavailable. Showing original order.")).toBeVisible();
  const originalLock = screen.getByRole("button", { name: /pnpm-lock.yaml/ });
  const originalCore = screen.getByRole("button", { name: /src\/payments.ts/ });
  expect(originalLock.compareDocumentPosition(originalCore) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

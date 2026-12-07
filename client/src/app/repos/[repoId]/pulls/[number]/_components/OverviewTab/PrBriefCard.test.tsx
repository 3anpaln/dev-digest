import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type { BriefFocus, BriefRevision, PrBrief, PrBriefResponse } from "@devdigest/shared";
import { useState } from "react";
import brief from "../../../../../../../../messages/en/brief.json";
import blast from "../../../../../../../../messages/en/blast.json";
import prReview from "../../../../../../../../messages/en/prReview.json";
import shell from "../../../../../../../../messages/en/shell.json";
import { OverviewTab } from "./OverviewTab";
import { DiffTab } from "../DiffTab/DiffTab";

const revision: BriefRevision = { base_sha: "base", head_sha: "head" };
const saved: PrBrief = {
  base_sha: "base",
  head_sha: "head",
  summary: "Explain the entry point.",
  intent: { summary: "Make the entry point discoverable.", in_scope: [], out_of_scope: [] },
  blast: null,
  risks: { risks: [{ kind: "behavior", severity: "low", title: "Callers", explanation: "Check callers.", file_refs: ["src/entry.ts"] }] },
  history: { history: [] },
  review_focus: [{ file: "src/entry.ts", line: 12, side: "RIGHT", reason: "Look at the new entry point." }],
  risk_targets: [],
  attribution: [{ type: "Docs", agents: [
    { id: "00000000-0000-4000-8000-000000000001", name: "General Reviewer" },
    { id: "00000000-0000-4000-8000-000000000002", name: "API Reviewer" },
  ] }],
  evidence: { intent: "available", blast: "missing", attachments: "available", description: "available", files: "available" },
};

function context(children: React.ReactNode, cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return (
    <QueryClientProvider client={cache}>
      <NextIntlClientProvider locale="en" messages={{ brief, blast, prReview, shell }}>
        {children}
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}

function overview(detail = revision, detailConfirmed = true, onFocus: (target: BriefFocus) => void = vi.fn()) {
  return <OverviewTab prBody="The pull request description." prId="pr-id" repoId="repo-id" repoFullName={null}
    revision={detail} detailConfirmed={detailConfirmed} onFocus={onFocus} />;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("retries a read, generates explicitly, resumes after reload, and keeps a saved result after refresh failure", async () => {
  let state: PrBriefResponse = { revision, brief: null, generation: { status: "idle" } };
  let failedRead = true;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const requests = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/blast")) return Response.json({}, { status: 503 });
    if (init?.method === "POST") {
      state = { ...state, generation: { status: "pending" } };
      if (!state.brief) await gate;
      return Response.json({ accepted: true }, { status: 202 });
    }
    if (failedRead) {
      failedRead = false;
      return Response.json({}, { status: 503 });
    }
    return Response.json(state);
  });
  vi.stubGlobal("fetch", requests);

  const firstMount = render(context(overview()));
  fireEvent.click(await screen.findByRole("button", { name: "Retry loading brief" }));
  const generate = await screen.findByRole("button", { name: "Generate brief" });
  expect(requests.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(0);
  fireEvent.click(generate);
  expect(await screen.findByText("Generating brief…")).toBeVisible();
  expect(generate).toBeDisabled();
  firstMount.unmount();
  render(context(overview()));
  expect(await screen.findByText("Generating brief…")).toBeVisible();
  release();
  state = { ...state, brief: saved, generation: { status: "idle" } };

  expect(await screen.findByText(saved.summary)).toBeVisible();
  expect(screen.getAllByRole("heading", { name: "Intent" })).toHaveLength(1);
  expect(screen.getAllByRole("heading", { name: "Blast radius" })).toHaveLength(1);
  expect(screen.getByText("The pull request description.")).toBeVisible();
  expect(screen.getByText("No usable Blast radius map was available.")).toBeVisible();
  expect(screen.getByText("Docs")).toBeVisible();
  expect(screen.getByText("General Reviewer, API Reviewer")).toBeVisible();
  expect(requests.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: "Refresh brief" }));
  expect(await screen.findByText("Refreshing brief…")).toBeVisible();
  expect(screen.getByText(saved.summary)).toBeVisible();
  state = { ...state, generation: { status: "failed", error: "generation_failed" } };
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not generate the brief.");
  expect(screen.getByText(saved.summary)).toBeVisible();
  expect(screen.getByRole("button", { name: "Refresh brief" })).toBeEnabled();
});

it("waits for detail confirmation and disables focus links for either outdated SHA", async () => {
  const request = vi.fn(async () => Response.json({ revision, brief: saved, generation: { status: "idle" } }));
  vi.stubGlobal("fetch", request);
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { rerender } = render(context(overview(revision, false), cache));
  expect(await screen.findByText("Checking the pull request revision…")).toBeVisible();
  expect(screen.queryByRole("button", { name: "src/entry.ts:12" })).toBeNull();
  rerender(context(overview(), cache));
  expect(screen.getByRole("button", { name: "src/entry.ts:12" })).toBeEnabled();

  for (const mismatch of [{ ...revision, base_sha: "different" }, { ...revision, head_sha: "different" }]) {
    rerender(context(overview(mismatch), cache));
    expect(screen.getByText(/This brief is outdated/)).toBeVisible();
    expect(screen.getByText("src/entry.ts:12")).toBeVisible();
    expect(screen.queryByRole("button", { name: "src/entry.ts:12" })).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh brief" })).toBeEnabled();
  }
});

it("keeps an outdated brief marked while a refresh resumes after reload", async () => {
  const currentRevision = { base_sha: saved.base_sha, head_sha: "new-head" };
  const currentBrief = { ...saved, ...currentRevision, summary: "Explain the updated entry point." };
  let state: PrBriefResponse = { revision: currentRevision, brief: saved, generation: { status: "pending" } };
  const request = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(state));
  vi.stubGlobal("fetch", request);

  render(context(overview(currentRevision)));
  expect(await screen.findByText("Refreshing brief…")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("Refreshing brief…");
  expect(screen.getByText("This brief is outdated.")).toBeVisible();
  expect(screen.getByText(saved.summary)).toBeVisible();
  expect(screen.queryByRole("button", { name: "src/entry.ts:12" })).toBeNull();
  expect(screen.getByRole("button", { name: "Refresh brief" })).toBeDisabled();

  state = { ...state, brief: currentBrief, generation: { status: "idle" } };
  expect(await screen.findByText(currentBrief.summary)).toBeVisible();
  expect(screen.queryByText(/This brief is outdated/)).toBeNull();
  expect(screen.queryByText("Refreshing brief…")).toBeNull();
  expect(screen.getByRole("button", { name: "src/entry.ts:12" })).toBeEnabled();
  expect(request.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
});

it.each(["smartOrder", "originalOrder"] as const)("focuses the added line after a diff marker in %s", async (order) => {
  const noNewlineMarker = "\\ No newline at end of file";
  const entry = {
    path: "src/entry.ts",
    additions: 200,
    deletions: 1,
    patch: ["@@ -12 +12 @@", "-old entry", noNewlineMarker, "+new entry", noNewlineMarker].join("\n"),
  };
  const findings = { path: "src/other.ts", additions: 1, deletions: 0, patch: null };
  let revealGrouping!: () => void;
  const grouping = new Promise<void>((resolve) => { revealGrouping = resolve; });
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/brief")) return Response.json({ revision, brief: saved, generation: { status: "idle" } });
    if (url.endsWith("/smart-diff")) {
      await grouping;
      return Response.json({ groups: [{ role: "core", files: [entry, findings] }] });
    }
    return Response.json([]);
  });

  function Journey() {
    const [target, setTarget] = useState<BriefFocus>();
    return target ? <DiffTab prId="pr-id" filesCount={2} files={[entry, findings]} revision="head" target={target}
      findings={[]} order={order} /> : overview(revision, true, setTarget);
  }

  render(context(<Journey />));
  fireEvent.click(await screen.findByRole("button", { name: "src/entry.ts:12" }));
  revealGrouping();
  await waitFor(() => expect(document.activeElement).toHaveTextContent("new entry"));
  expect(screen.getAllByText(noNewlineMarker)).toHaveLength(2);
  expect(screen.getByRole("button", { name: /src\/entry.ts/ })).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("button", { name: order === "smartOrder" ? "Smart order" : "Original order" }))
    .toHaveAttribute("aria-pressed", "true");
});

it("focuses the file header for a missing line and reports a missing file", async () => {
  vi.stubGlobal("fetch", async () => Response.json([]));
  const { unmount } = render(context(<DiffTab prId="pr-id" filesCount={1}
    files={[{ path: "src/entry.ts", additions: 0, deletions: 1, patch: null }]}
    findings={[]} revision="head" order="originalOrder" target={saved.review_focus[0]} />));
  expect(screen.getByRole("button", { name: /src\/entry.ts/ })).toHaveFocus();
  unmount();
  render(context(<DiffTab prId="pr-id" filesCount={0} files={[]} findings={[]}
    revision="head" order="originalOrder" target={saved.review_focus[0]} />));
  expect(screen.getByText("File not in this PR’s diff.")).toBeVisible();
});

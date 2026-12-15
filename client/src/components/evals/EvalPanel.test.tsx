import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { EvalCaseDetail, EvalDatasetRunDetail, EvalRunPreview } from "@devdigest/shared";
import { EvalPanel } from "./EvalPanel";
import { EvalRunTable } from "./EvalRunViews";

const agent = { kind: "agent", id: "00000000-0000-4000-8000-000000000001" } as const;
const skill = { kind: "skill", id: "00000000-0000-4000-8000-000000000002" } as const;
const reviewerId = "00000000-0000-4000-8000-000000000003";
const baselineId = "10000000-0000-4000-8000-000000000004";
const candidateId = "20000000-0000-4000-8000-000000000005";
const caseId = "00000000-0000-4000-8000-000000000006";
const rawDiff = "--- a/src/file.ts\n+++ b/src/file.ts\n@@ -1 +1,2 @@\n-export const old = 3;\n+export const value = 1;\n+export const other = 2;";
const example: EvalCaseDetail = {
  id: caseId, owner: skill, name: "Existing fixture", revision: 2, state: "active", source: null,
  notes: null, expectation: { kind: "must_find", file: "src/file.ts", startLine: 1, endLine: 2 },
  fixture: { rawDiff, metadata: {}, context: {}, omissions: [] },
  latest: { runId: baselineId, revision: 1, passed: true },
};
const baseline: EvalDatasetRunDetail = {
  id: baselineId, owner: skill, ownerName: "Regression skill", status: "completed", datasetVersion: "baseline-dataset",
  scorerVersion: "baseline-scorer", createdAt: "2026-12-11T12:00:00Z", startedAt: null, completedAt: null,
  configuration: {
    agentId: agent.id, agentName: "First reviewer", agentVersion: 3, model: { provider: "openai", model: "gpt-base" },
    modelMode: "cheapest", strategy: "single-pass", allowRetry: false, promptVersion: "old-prompt", fingerprint: "old-config",
    skills: [{ id: skill.id, name: "Regression skill", version: 1 }],
  },
  plannedRequests: 1, maxAttempts: 1, attempts: 1, caseCount: 1, inputCount: 1, unsettledAttempts: 0,
  cost: { knownUsd: null, complete: false },
  metrics: { matched: 0, missed: 1, forbidden: 0, unjudged: 0, grounded: 0, dropped: 0, casesPassed: 0,
    casesScored: 1, recall: 0, precision: null, grounding: null },
  failure: null, systemPrompt: "Review the original feature.", results: [],
};
const candidate: EvalDatasetRunDetail = {
  ...baseline, id: candidateId, datasetVersion: "candidate-dataset", scorerVersion: "candidate-scorer",
  createdAt: "2026-12-12T12:00:00Z", cost: { knownUsd: .004, complete: true },
  configuration: {
    ...baseline.configuration, agentId: reviewerId, agentName: "Second reviewer", agentVersion: 4,
    model: { provider: "anthropic", model: "claude-next" }, promptVersion: "new-prompt", allowRetry: true,
    skills: [{ id: skill.id, name: "Regression skill", version: 2 }],
  },
  metrics: { matched: 1, missed: 0, forbidden: 0, unjudged: 0, grounded: 1, dropped: 0, casesPassed: 1,
    casesScored: 1, recall: 1, precision: 1, grounding: 1 },
  systemPrompt: "Review the modified feature.",
  results: [{
    inputId: "input", dropped: [], metrics: baseline.metrics!,
    outcomes: [{
      caseId, revision: 2, name: "Check the exported value", expectation: example.expectation!, passed: true,
      actual: [{
        id: "found", title: "An overlapping finding", file: "src/file.ts", start_line: 2, end_line: 3,
        severity: "WARNING", category: "bug", confidence: 1, rationale: "The actual range overlaps the required location.",
      }],
    }],
  }],
};

function renderEval(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows history provenance and cost availability for each run status", () => {
  render(<EvalRunTable dashboard runs={[
    candidate,
    { ...baseline, id: "queued", status: "queued" },
    { ...baseline, id: "running", status: "running" },
    { ...baseline, id: "failed", status: "failed" },
  ]} />);
  const table = within(screen.getByRole("table", { name: "Recent workspace eval runs" }));
  const completed = within(table.getByRole("row", { name: /completed/ }));
  expect(completed.getByRole("cell", { name: /anthropic\/claude-next/ })).toBeVisible();
  expect(completed.getByText("Agent v4")).toBeVisible();
  expect(completed.getByText("Prompt new-prompt")).toBeVisible();
  expect(completed.getByTitle("candidate-dataset")).toBeVisible();
  expect(completed.getByText("$0.0040")).toBeVisible();
  expect(completed.getByRole("link", { name: "Regression skill" })).toHaveAttribute("href",
    `/skills?skill=${skill.id}&tab=evals`);
  expect(completed.getByText("Second reviewer")).toBeVisible();
  for (const status of ["queued", "running", "failed"]) {
    const row = within(table.getByRole("row", { name: new RegExp(status) }));
    expect(row.getByText(status)).toBeVisible();
    expect(row.getByText("Unknown")).toBeVisible();
  }
});

it("keeps an unlinked skill's cases and history readable and targets the selected reviewer after linking", async () => {
  let linked = false;
  let cases = [example];
  const saves: unknown[] = [];
  const plans: { url: string; options: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/workspace")) return Response.json({ workspaceId: "workspace" });
    if (url.endsWith("/eval-reviewers")) return Response.json(linked
      ? [{ id: agent.id, name: "First reviewer" }, { id: reviewerId, name: "Second reviewer" }] : []);
    if (url.includes("/eval/runs?")) return Response.json({ runs: [baseline], nextCursor: null });
    if (url.includes("/eval/cases?")) return Response.json(cases);
    if (url.endsWith("/eval/cases")) {
      saves.push(JSON.parse(String(options?.body)));
      const created: EvalCaseDetail = { ...example, id: "new-case", name: "New clean fixture", revision: 1,
        latest: null, expectation: { kind: "clean" } };
      cases = [...cases, created];
      return Response.json(created);
    }
    if (url.endsWith("/eval-runs/preview")) {
      plans.push({ url: new URL(url).pathname, options: JSON.parse(String(options?.body)) });
      const model = candidate.configuration.model;
      return Response.json({
        planId: "skill-plan", owner: skill, datasetVersion: "skill-dataset", cases: cases.length, inputs: 1,
        models: [model], savedModel: model, estimatedCost: .002, plannedRequests: 1, maxAttempts: 1,
        differences: [], issue: null, configuration: candidate.configuration,
      } satisfies EvalRunPreview);
    }
    throw new Error("Unexpected URL " + url);
  }));
  const initial = renderEval(<EvalPanel owner={skill} />);
  expect(await screen.findByText("Link this enabled skill to a reviewer to run its dataset.")).toBeVisible();
  expect(await screen.findByText("Existing fixture")).toBeVisible();
  expect(screen.getByText("Unrun")).toBeVisible();
  expect(screen.getByRole("link", { name: "Earlier result (r1): Passed" })).toHaveAttribute("href", "/eval/runs/" + baselineId);
  expect(await screen.findByRole("table", { name: "Run history" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Run evals" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "New case" }));
  const form = within(screen.getByRole("dialog", { name: "New skill eval case" }));
  fireEvent.change(form.getByLabelText("Case name"), { target: { value: "New clean fixture" } });
  fireEvent.change(form.getByLabelText("Expectation"), { target: { value: "clean" } });
  fireEvent.change(form.getByLabelText("Unified diff"), { target: { value: rawDiff } });
  fireEvent.click(form.getByRole("button", { name: "Save eval case" }));
  expect(await screen.findByText("New clean fixture")).toBeVisible();
  expect(saves).toEqual([{ name: "New clean fixture", owner: skill, rawDiff, expectation: { kind: "clean" }, notes: "" }]);
  initial.unmount();

  linked = true;
  renderEval(<EvalPanel owner={skill} />);
  fireEvent.change(await screen.findByRole("combobox", { name: "Reviewer" }), { target: { value: reviewerId } });
  const run = screen.getByRole("button", { name: "Run evals" });
  await waitFor(() => expect(run).toBeEnabled());
  fireEvent.click(run);
  expect(await screen.findByText("Effective model")).toHaveTextContent("anthropic/claude-next");
  expect(plans).toEqual([{ url: `/agents/${reviewerId}/eval-runs/preview`, options: { owner: skill, allowRetry: false } }]);
});

it("shows case results and previews only the checked cases", async () => {
  const passed = { ...example, owner: agent, name: "Passing case", inLatestRun: true,
    latest: { runId: baselineId, revision: example.revision, passed: true, ranAt: baseline.createdAt } };
  const other = { ...example, owner: agent, id: reviewerId, name: "Previously failing case", inLatestRun: false,
    latest: { runId: candidateId, revision: example.revision, passed: false } };
  const previews: unknown[] = [];
  const starts: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/workspace")) return Response.json({ workspaceId: "workspace" });
    if (url.includes("/eval/runs?")) return Response.json({ runs: [], nextCursor: null });
    if (url.includes("/eval/cases?")) return Response.json([passed, other]);
    if (url.endsWith("/eval-runs/preview")) {
      previews.push(JSON.parse(String(options?.body)));
      return Response.json({ cases: 1, models: [], differences: [], configuration: candidate.configuration,
        planId: "selection", datasetVersion: "selected", plannedRequests: 1, maxAttempts: 1 });
    }
    if (url.endsWith("/eval-runs")) {
      starts.push(JSON.parse(String(options?.body)));
      return Response.json({ ...candidate, owner: agent }, { status: 202 });
    }
    if (url.endsWith(candidateId)) return Response.json({ ...candidate, owner: agent });
    throw new Error("Unexpected URL " + url);
  }));
  renderEval(<EvalPanel owner={agent} />);
  const passing = await screen.findByRole("checkbox", { name: "Include Passing case in next run" });
  const omitted = screen.getByRole("checkbox", { name: "Include Previously failing case in next run" });
  expect(passing).toBeChecked();
  expect(omitted).toBeChecked();
  expect(screen.getByText("1/2 passing")).toBeVisible();
  const row = within(screen.getByText("Previously failing case").closest("li")!);
  expect(row.getByText("Failed")).toBeVisible();
  expect(row.getByText("Not in latest run")).toBeVisible();
  expect(row.getByRole("link", { name: "Last scored run" })).toHaveAttribute("href", "/eval/runs/" + candidateId);
  fireEvent.click(omitted);
  fireEvent.click(screen.getByRole("button", { name: "Run selected evals (1)" }));
  await screen.findByText("Effective model");
  expect(previews).toEqual([{ owner: agent, caseIds: [caseId], allowRetry: false }]);
  fireEvent.click(screen.getByRole("button", { name: "Start eval run" }));
  await screen.findByRole("dialog", { name: "Evaluation run" });
  expect(starts).toEqual([expect.objectContaining({ options: previews[0], planId: "selection" })]);
  expect(omitted).toBeChecked();
});

it("compares versions in chronological order, restores focus, and shows expected and actual case evidence", async () => {
  let detailFailed = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/workspace")) return Response.json({ workspaceId: "workspace" });
    if (url.endsWith("/eval-reviewers")) return Response.json([{ id: reviewerId, name: "Second reviewer" }]);
    if (url.includes("/eval/runs?")) return Response.json({ runs: [candidate, baseline], nextCursor: null });
    if (url.includes("/eval/cases?")) return Response.json([example]);
    if (url.endsWith(baselineId)) {
      if (detailFailed) return Response.json(baseline);
      detailFailed = true;
      return Response.json({ error: { message: "Run detail is temporarily unavailable." } }, { status: 503 });
    }
    if (url.endsWith(candidateId)) return Response.json(candidate);
    if (url.endsWith("/eval-runs/preview")) return Response.json({
      issue: "The baseline model is unavailable.", models: [], differences: [],
      savedModel: candidate.configuration.model, planId: null,
    });
    throw new Error("Unexpected URL " + url);
  }));
  renderEval(<EvalPanel owner={skill} />);
  const recent = await screen.findByRole("checkbox", { name: /200000/ });
  const older = screen.getByRole("checkbox", { name: /100000/ });
  const compare = screen.getByRole("button", { name: "Compare selected runs" });
  expect(compare).toBeDisabled();
  fireEvent.click(recent);
  fireEvent.click(older);
  compare.focus();
  fireEvent.click(compare);
  const dialog = within(screen.getByRole("dialog", { name: "Compare runs" }));
  const alert = await dialog.findByRole("alert");
  expect(alert).toHaveFocus();
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  expect(await dialog.findByText("Different dataset and scorer versions. These results describe separate run conditions.")).toBeVisible();
  expect(dialog.getByText("Baseline").parentElement).toHaveTextContent("First reviewer");
  expect(dialog.getByText("Candidate").parentElement).toHaveTextContent("Second reviewer");
  expect(dialog.getByText("System prompt diff").parentElement).toHaveTextContent("+ Review the modified feature.");
  expect(dialog.getByText("100 percentage points")).toBeVisible();
  expect(dialog.getByText(/Retries allowed/)).toHaveTextContent("Regression skill v2");
  expect(dialog.getByRole("button", { name: "Replay baseline" })).toBeEnabled();
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(compare).toHaveFocus();

  const row = within(screen.getByRole("row", { name: /anthropic\/claude-next/ }));
  fireEvent.click(row.getByRole("button"));
  const detail = within(screen.getByRole("dialog", { name: "Evaluation run" }));
  fireEvent.click(await detail.findByText(/Passed · Check the exported value/));
  expect(detail.getByText("src/file.ts:1–2")).toBeVisible();
  expect(detail.getByText("src/file.ts:2–3")).toBeVisible();
  expect(detail.getByText("An overlapping finding")).toBeVisible();
  fireEvent.click(detail.getByText("How are metrics scored?"));
  expect(detail.getByText(/Location recall counts required findings matched by the same file and overlapping lines/)).toBeVisible();
});

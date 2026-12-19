import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import type { EvalCaseDetail, EvalDatasetRunSummary, EvalFindingPreview, EvalRunOptions, EvalRunPreview } from "@devdigest/shared";
import { EvalCaseEditor } from "./EvalCaseEditor";
import { FindingEvalCaseDialog } from "./FindingEvalCaseDialog";
import { EvalRunDialog } from "./EvalRunDialog";

const owner = { id: "00000000-0000-4000-8000-000000000001", kind: "agent" } as const;
const findingId = "00000000-0000-4000-8000-000000000002";
const runId = "00000000-0000-4000-8000-000000000003";
const skill = { kind: "skill", id: "00000000-0000-4000-8000-000000000004" } as const;
const repoId = "00000000-0000-4000-8000-000000000005";
const reviewHref = "#review-current-revision";
const model = { provider: "openai", model: "gpt-4o-mini" } as const;
const configuration: EvalDatasetRunSummary["configuration"] = {
  agentId: owner.id, agentName: "Reviewer", agentVersion: 1, model, modelMode: "cheapest",
  strategy: "single-pass", allowRetry: false, promptVersion: "prompt", fingerprint: "config", skills: [],
};
const expectation = { kind: "must_not_flag", file: "src/sample.ts", startLine: 2, endLine: 2 } as const;
const preview: EvalFindingPreview = {
  source: { findingId, agentId: owner.id, runId, decision: "dismissed", decidedAt: "2026-12-13T12:00:00Z" },
  name: "Review the sample value", expectation,
  state: "draft", destinations: [{ ...owner, name: "Reviewer" }, { ...skill, name: "Regression skill" }],
  fixture: {
    rawDiff: "--- a/src/sample.ts\n+++ b/src/sample.ts\n@@ -2 +2,2 @@\n-old\n+new\n+next",
    metadata: { title: "Check the sample", number: 42, repoId }, context: {}, omissions: [],
  },
};
const runPreview: EvalRunPreview = {
  planId: "confirmed-plan", owner, datasetVersion: "dataset-version", cases: 1, inputs: 1, models: [model],
  savedModel: model, estimatedCost: .001, plannedRequests: 1, maxAttempts: 1, differences: [], issue: null, configuration,
};

function renderEval(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  { decision: "accepted", kind: "must_find", state: "active", destination: owner, message: "Eval case saved." },
  { decision: "dismissed", kind: "must_not_flag", state: "draft", destination: skill,
    message: "Draft saved. Confirm it in Evals before running." },
] as const)("previews a $decision finding and saves only after confirmation", async ({ decision, kind, state, destination, message }) => {
  const findingPreview: EvalFindingPreview = {
    ...preview, source: { ...preview.source, decision }, expectation: { ...expectation, kind }, state,
  };
  const requests: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/workspace")) return Response.json({ workspaceId: "workspace" });
    if (url.endsWith("/eval-case-preview")) return Response.json(findingPreview);
    if (url.endsWith("/eval-cases")) {
      requests.push(JSON.parse(String(options?.body)));
      return Response.json({ ...findingPreview, id: findingId, owner: destination, revision: 1 });
    }
    throw new Error("Unexpected URL " + url);
  }));
  const close = vi.fn();
  const dialog = <FindingEvalCaseDialog findingId={findingId} reviewHref={reviewHref} onClose={close} />;
  const instance = renderEval(dialog);
  expect(await screen.findByText("Frozen review input")).toBeVisible();
  expect(screen.getByText("src/sample.ts:2")).toBeVisible();
  expect(screen.getByRole("link", { name: "PR #42" })).toHaveAttribute("href",
    `/repos/${repoId}/pulls/42?tab=findings#review-run-${runId}`);
  expect(screen.getByRole("combobox", { name: "Save to" })).toHaveValue(owner.id);
  expect(requests).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(close).toHaveBeenCalledOnce();
  expect(requests).toHaveLength(0);

  instance.unmount();
  renderEval(dialog);
  fireEvent.change(await screen.findByRole("combobox", { name: "Save to" }), { target: { value: destination.id } });
  fireEvent.click(await screen.findByRole("button", { name: "Save eval case" }));
  expect(await screen.findByText(message)).toBeVisible();
  expect(requests).toEqual([{ owner: destination, source: findingPreview.source }]);
});

it("focuses the unavailable replay alert, offers the current review, and restores focus on dismissal", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/workspace")) return Response.json({ workspaceId: "workspace" });
    if (url.endsWith("/eval-case-preview")) {
      return Response.json({ error: { code: "eval_replay_unavailable", message: "The original reviewed diff is unavailable." } },
        { status: 409 });
    }
    throw new Error("Unexpected URL " + url);
  }));
  function FindingTrigger() {
    const [open, setOpen] = useState(false);
    return <>
      <button onClick={() => setOpen(true)}>Open preview</button>
      {open && <FindingEvalCaseDialog findingId={findingId} reviewHref={reviewHref} onClose={() => setOpen(false)} />}
    </>;
  }
  renderEval(<FindingTrigger />);
  const trigger = screen.getByRole("button", { name: "Open preview" });
  trigger.focus();
  fireEvent.click(trigger);
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("The original reviewed diff is unavailable.");
  expect(alert).toHaveFocus();
  expect(within(alert).getByRole("link", { name: "Review the current revision" })).toHaveAttribute("href", reviewHref);
  expect(screen.queryByRole("button", { name: "Save eval case" })).toBeNull();
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger).toHaveFocus();
});

it("shows the source and frozen range of a draft and activates it only after explicit confirmation", async () => {
  const saved: EvalCaseDetail = {
    id: findingId, name: preview.name, owner, revision: 2, state: "draft",
    source: preview.source, expectation: { ...expectation, endLine: 3 },
    fixture: preview.fixture, latest: null, notes: null,
  };
  const confirms: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/workspace")) return Response.json({ workspaceId: "workspace" });
    if (url.endsWith("/eval/cases/" + findingId)) return Response.json(saved);
    if (url.endsWith("/confirm")) {
      confirms.push(JSON.parse(String(options?.body)));
      return Response.json({ ...saved, revision: 3, state: "active" });
    }
    throw new Error("Unexpected URL " + url);
  }));
  const close = vi.fn();
  renderEval(<EvalCaseEditor owner={owner} caseId={findingId} onClose={close} />);
  expect(await screen.findByText("Revision 2 · draft")).toBeVisible();
  expect(screen.getByRole("link", { name: "PR #42" })).toBeVisible();
  expect(screen.getByLabelText("Expectation")).toHaveValue("must_not_flag");
  expect(screen.getByLabelText("File")).toHaveValue("src/sample.ts");
  expect(screen.getByLabelText("Start line")).toHaveValue(2);
  expect(screen.getByLabelText("End line")).toHaveValue(3);
  fireEvent.click(screen.getByText("Source identifiers"));
  expect(screen.getByText(findingId)).toBeVisible();
  expect(screen.getByText(runId)).toBeVisible();
  fireEvent.click(screen.getByText("Frozen review input · src/sample.ts:2–3"));
  expect(screen.getByText(/@@ -2 \+2,2 @@/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Confirm draft" }));
  expect(screen.getByText("Confirm this saved draft so future runs score its expectation.")).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Keep draft" }));
  expect(screen.getByRole("button", { name: "Confirm draft" })).toHaveFocus();
  expect(confirms).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Confirm draft" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm eval case" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(confirms).toEqual([{ revision: 2 }]);
});

it("keeps the latest pasted preview and saves the chosen file and inclusive range from it", async () => {
  let resolveOld!: (response: Response) => void;
  const oldPreview = new Promise<Response>((resolve) => { resolveOld = resolve; });
  const oldDiff = preview.fixture.rawDiff;
  const first = "--- a/src/old.ts\n+++ b/src/renamed.ts\n@@ -2 +2,2 @@\n-old\n+new\n+next\n@@ -20 +21 @@\n-old\n+new\n";
  const second = "--- /dev/null\n+++ b/src/extra.ts\n@@ -0,0 +1 @@\n+extra";
  const rawDiff = first + second;
  const saves: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/workspace")) return Response.json({ workspaceId: "workspace" });
    if (url.endsWith("/eval/cases/preview")) {
      if (JSON.parse(String(options?.body)).rawDiff === oldDiff) return oldPreview;
      return Response.json({ files: [
        { path: "src/renamed.ts", rawRange: [0, first.length], spans: [{ startLine: 2, endLine: 3 }, { startLine: 21, endLine: 21 }] },
        { path: "src/extra.ts", rawRange: [first.length, rawDiff.length], spans: [{ startLine: 1, endLine: 1 }] },
      ] });
    }
    if (url.endsWith("/eval/cases")) {
      saves.push(JSON.parse(String(options?.body)));
      return Response.json({ id: findingId, owner: skill });
    }
    throw new Error("Unexpected URL " + url);
  }));
  const close = vi.fn();
  renderEval(<EvalCaseEditor owner={skill} onClose={close} />);
  const diffInput = screen.getByLabelText("Unified diff");
  const previewButton = screen.getByRole("button", { name: "Preview diff" });
  const save = screen.getByRole("button", { name: "Save eval case" });
  fireEvent.change(screen.getByLabelText("Case name"), { target: { value: "Manual expectation" } });
  fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "Keep this note" } });
  fireEvent.change(diffInput, { target: { value: oldDiff } });
  fireEvent.click(previewButton);
  expect(await screen.findByText("Parsing diff…")).toBeVisible();
  fireEvent.change(diffInput, { target: { value: rawDiff } });
  await waitFor(() => expect(previewButton).toBeEnabled());
  fireEvent.click(previewButton);
  const fileInput = await screen.findByLabelText("File");
  await act(async () => resolveOld(Response.json({ files: [{ path: "src/sample.ts",
    rawRange: [0, oldDiff.length], spans: [{ startLine: 2, endLine: 3 }] }] })));
  expect(screen.queryByRole("option", { name: "src/sample.ts" })).not.toBeInTheDocument();

  fireEvent.change(fileInput, { target: { value: "src/renamed.ts" } });
  expect(screen.getByRole("option", { name: "Line 21" })).toBeVisible();
  fireEvent.change(screen.getByLabelText("End line (optional)"), { target: { value: 21 } });
  fireEvent.click(save);
  expect(screen.getByRole("alert")).toHaveFocus();
  expect(screen.getByRole("alert")).toHaveTextContent("selected new-side span");
  expect(diffInput).toHaveValue(rawDiff);
  expect(screen.getByLabelText("Notes")).toHaveValue("Keep this note");
  expect(saves).toEqual([]);

  fireEvent.change(fileInput, { target: { value: "src/extra.ts" } });
  expect(screen.getByLabelText("Start line")).toHaveValue(1);
  expect(screen.getByLabelText("End line (optional)")).toHaveValue(null);
  fireEvent.change(screen.getByLabelText("Expectation"), { target: { value: "must_not_flag" } });
  fireEvent.change(fileInput, { target: { value: "src/renamed.ts" } });
  fireEvent.change(screen.getByLabelText("End line (optional)"), { target: { value: 3 } });
  expect(screen.getByText("Expected location src/renamed.ts:2–3")).toBeVisible();
  fireEvent.click(save);
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(saves).toEqual([{ name: "Manual expectation", owner: skill, rawDiff, notes: "Keep this note",
    expectation: { kind: "must_not_flag", file: "src/renamed.ts", startLine: 2, endLine: 3 } }]);
});

it("retains invalid pasted input, reports the size limit, and recovers with a clean-only preview", async () => {
  const rawDiff = "--- a/src/removed.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-removed";
  const saves: unknown[] = [];
  const requests = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/workspace")) return Response.json({ workspaceId: "workspace" });
    if (url.endsWith("/eval/cases/preview")) return JSON.parse(String(options?.body)).rawDiff === rawDiff
      ? Response.json({ files: [] })
      : Response.json({ error: { message: "Provide a unified diff with valid file hunks." } }, { status: 422 });
    if (url.endsWith("/eval/cases")) {
      saves.push(JSON.parse(String(options?.body)));
      return Response.json({ id: findingId, owner: skill });
    }
    throw new Error("Unexpected URL " + url);
  });
  vi.stubGlobal("fetch", requests);
  const close = vi.fn();
  renderEval(<EvalCaseEditor owner={skill} onClose={close} />);
  const diffInput = screen.getByLabelText("Unified diff");
  const previewButton = screen.getByRole("button", { name: "Preview diff" });
  fireEvent.change(screen.getByLabelText("Case name"), { target: { value: "Clean deletion" } });
  fireEvent.change(diffInput, { target: { value: "not a patch" } });
  fireEvent.click(previewButton);
  expect(await screen.findByRole("alert")).toHaveTextContent("Provide a unified diff");
  expect(diffInput).toHaveValue("not a patch");
  fireEvent.change(diffInput, { target: { value: "é".repeat(262145) } });
  fireEvent.click(previewButton);
  expect(screen.getByRole("alert")).toHaveTextContent("512 KiB");
  expect(requests.mock.calls.filter(([url]) => url.endsWith("/eval/cases/preview"))).toHaveLength(1);

  fireEvent.change(diffInput, { target: { value: rawDiff } });
  fireEvent.click(previewButton);
  expect(await screen.findByText("This diff supports an expectation for the entire diff.")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Expectation"), { target: { value: "clean" } });
  fireEvent.click(screen.getByRole("button", { name: "Save eval case" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(saves).toEqual([{ name: "Clean deletion", owner: skill, rawDiff, notes: "", expectation: { kind: "clean" } }]);
});

it("reuses the idempotency key after an ambiguous server response for the same plan", async () => {
  const ids: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/workspace")) return Response.json({ workspaceId: "workspace" });
    if (url.endsWith("/eval-runs/preview")) return Response.json(runPreview);
    if (url.endsWith("/eval-runs")) {
      ids.push(JSON.parse(String(options?.body)).requestId);
      if (ids.length === 1) throw new Error("Connection lost");
      return Response.json({ id: runId } satisfies Pick<EvalDatasetRunSummary, "id">);
    }
    throw new Error("Unexpected URL " + url);
  }));
  const started = vi.fn();
  renderEval(<EvalRunDialog owner={owner} agentId={owner.id} onStarted={started} onClose={vi.fn()} />);
  const start = await screen.findByRole("button", { name: "Start eval run" });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  fireEvent.click(await screen.findByRole("button", { name: "Refresh preview" }));
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  await waitFor(() => expect(started).toHaveBeenCalledWith(runId));
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
});

it("shows the baseline model, requires a replacement if it becomes unavailable, and confirms its updated retry plan", async () => {
  const original = { provider: "anthropic", model: "claude-baseline" } as const;
  const baseline: EvalDatasetRunSummary = {
    id: runId, owner, ownerName: "Reviewer", status: "completed", datasetVersion: runPreview.datasetVersion,
    scorerVersion: "scorer", createdAt: "2026-12-12T12:00:00Z", startedAt: null, completedAt: null,
    configuration: { ...configuration, model: original }, plannedRequests: 1, maxAttempts: 1, attempts: 1,
    caseCount: 1, inputCount: 1, unsettledAttempts: 0, cost: { knownUsd: .004, complete: true }, metrics: null, failure: null,
  };
  const requests: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/workspace")) return Response.json({ workspaceId: "workspace" });
    if (url.endsWith("/eval-runs/preview")) {
      const request: EvalRunOptions = JSON.parse(String(options?.body));
      if (!request.allowRetry) return Response.json({ ...runPreview, models: [model, original],
        configuration: { ...configuration, model: original, modelMode: "baseline" }, differences: ["System prompt"] });
      if (!request.model) return Response.json({ ...runPreview, planId: null, configuration: null, estimatedCost: null,
        maxAttempts: 2, issue: "The selected model is unavailable. Choose another eligible model." });
      return Response.json({ ...runPreview, planId: "replacement-plan", maxAttempts: 2,
        configuration: { ...configuration, modelMode: "explicit", allowRetry: true },
        differences: ["Provider or model", "System prompt", "Retry policy", "Provider request plan"] });
    }
    if (url.endsWith("/eval-runs")) {
      requests.push(JSON.parse(String(options?.body)));
      return Response.json({ id: runId });
    }
    throw new Error("Unexpected URL " + url);
  }));
  renderEval(<EvalRunDialog owner={owner} agentId={owner.id} baseline={baseline} onStarted={vi.fn()} onClose={vi.fn()} />);
  expect(await screen.findByText("Changes from baseline: System prompt")).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Model for this run" })).toHaveValue("default");
  expect(screen.getByText("Effective model")).toHaveTextContent("anthropic/claude-baseline");
  const retry = screen.getByRole("checkbox", { name: "Allow one retry per failed request" });
  expect(retry).not.toBeChecked();
  fireEvent.click(retry);
  expect(await screen.findByRole("alert")).toHaveTextContent("The selected model is unavailable.");
  expect(screen.getByRole("alert")).toHaveFocus();
  const start = screen.getByRole("button", { name: "Start eval run" });
  expect(start).toBeDisabled();
  expect(screen.getByText("Unavailable")).toBeVisible();
  expect(screen.queryByText("Configuration matches the baseline.")).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "Model for this run" }), { target: { value: "model:openai:gpt-4o-mini" } });
  expect(await screen.findByText("Changes from baseline: Provider or model, System prompt, Retry policy, Provider request plan")).toBeVisible();
  expect(screen.getByText("Maximum attempts").parentElement).toHaveTextContent("Maximum attempts2");
  expect(screen.getByText("Estimated cost").parentElement).toHaveTextContent("$0.0010");
  expect(requests).toHaveLength(0);
  fireEvent.click(start);
  await waitFor(() => expect(requests).toEqual([{
    options: { owner, baselineId: runId, allowRetry: true, model },
    planId: "replacement-plan", requestId: expect.any(String),
  }]));
});

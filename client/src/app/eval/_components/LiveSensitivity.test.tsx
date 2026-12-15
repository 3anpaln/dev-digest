import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { L06Experiment, L06Settings } from "@devdigest/shared";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../../../../messages/en/l06.json";
import { LiveSensitivitySettings } from "@/app/settings/[section]/_components/SettingsView/_components/LiveSensitivitySettings";
import { LiveSensitivity } from "./LiveSensitivity";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderView(child: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={client}>
    <NextIntlClientProvider locale="en" messages={{ l06: messages }} timeZone="UTC">{child}</NextIntlClientProvider>
  </QueryClientProvider>);
}

it("saves an explicit provider and model with valid limits and restores them on a fresh load", async () => {
  let settings: L06Settings = { model: null, maxCostUsd: 1, maxRequests: 10 };
  const savedSettings = { model: { provider: "openrouter", model: "fixture/test" }, maxCostUsd: 0.75, maxRequests: 5 };
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname;
    if (path === "/workspace") return Response.json({ workspaceId: "workspace-a" });
    if (path === "/providers/openrouter/models") return Response.json([{ id: "fixture/test", structuredOutput: true }]);
    if (path === "/settings/l06") {
      if (init?.method === "PUT") {
        settings = JSON.parse(String(init.body)) as L06Settings;
        writes.push(settings);
      }
      return Response.json({ canEdit: true, settings });
    }
    throw new Error(`Unexpected request ${path}`);
  }));

  const view = renderView(<LiveSensitivitySettings />);
  const provider = await screen.findByRole("combobox", { name: "Provider" });
  const cost = screen.getByRole("spinbutton", { name: "Maximum cost (USD)" });
  const requests = screen.getByRole("spinbutton", { name: "Maximum provider requests" });
  const save = screen.getByRole("button", { name: "Save settings" });
  expect(cost).toHaveValue(1);
  expect(requests).toHaveValue(10);
  expect(save).toBeDisabled();
  fireEvent.change(provider, { target: { value: "openrouter" } });
  fireEvent.click(await screen.findByRole("button", { name: "Model: Choose a model" }));
  fireEvent.click(await screen.findByRole("button", { name: "fixture/test" }));
  fireEvent.change(cost, { target: { value: "0.001" } });
  expect(save).toBeDisabled();
  fireEvent.change(cost, { target: { value: "0.75" } });
  fireEvent.change(requests, { target: { value: "5" } });
  fireEvent.click(save);
  expect(await screen.findByText("Settings saved.")).toBeInTheDocument();
  expect(writes).toEqual([savedSettings]);

  view.unmount();
  renderView(<LiveSensitivitySettings />);
  expect(await screen.findByRole("combobox", { name: "Provider" })).toHaveValue("openrouter");
  expect(screen.getByRole("button", { name: "Model: fixture/test" })).toBeInTheDocument();
  expect(screen.getByRole("spinbutton", { name: "Maximum cost (USD)" })).toHaveValue(0.75);
  expect(screen.getByRole("spinbutton", { name: "Maximum provider requests" })).toHaveValue(5);
});

it("starts only on submit and retains polled partial results after a stop and reload", async () => {
  const running: L06Experiment = {
    id: "00000000-0000-4000-8000-000000000001", status: "running", reason: null,
    settings: { model: { provider: "openrouter", model: "pinned/model" }, maxCostUsd: 1, maxRequests: 2 },
    createdAt: "2026-12-14T10:00:00.000Z", completedAt: null, requestedSets: 2,
    datasetVersion: "fixture-version", scorerVersion: "location-v2", attempts: [], results: [],
  };
  const stopped: L06Experiment = {
    ...running, status: "stopped", reason: "The request cap prevented the next prompt.", completedAt: running.createdAt,
    attempts: [
      { set: 1, condition: "baseline", state: "charged", boundUsd: 0.01, costUsd: 0.00725, dispatched: true },
      { set: 1, condition: "modified", state: "uncertain", boundUsd: 0.02, costUsd: null, dispatched: true },
    ],
    results: [
      { set: 1, condition: "baseline", promptVersion: "baseline-hash", outcomes: [],
        metrics: { matched: 1, missed: 1, forbidden: 1, unjudged: 0, grounded: 2, dropped: 1,
          casesPassed: 1, casesScored: 3, recall: 0.5, precision: 0.5, grounding: 2 / 3 } },
      { set: 1, condition: "modified", promptVersion: "modified-hash", outcomes: [],
        metrics: { matched: 0, missed: 2, forbidden: 0, unjudged: 0, grounded: 0, dropped: 0,
          casesPassed: 1, casesScored: 3, recall: 0, precision: null, grounding: null } },
    ],
  };
  const submissions: unknown[] = [];
  let activeReads = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname;
    if (path === "/workspace") return Response.json({ workspaceId: "workspace-a" });
    if (path === "/settings/l06") return Response.json({ canEdit: true, settings: {
      ...running.settings, model: { provider: "openai", model: "current/settings" },
    } });
    if (path === "/eval/l06") {
      if (init?.method === "POST") {
        submissions.push(JSON.parse(String(init.body)));
        return Response.json({ experiment: running }, { status: 202 });
      }
      return Response.json({ experiment: submissions.length === 0 ? null : activeReads++ === 0 ? running : stopped });
    }
    throw new Error(`Unexpected request ${path}`);
  }));

  const view = renderView(<LiveSensitivity />);
  const start = await screen.findByRole("button", { name: "Start live experiment" });
  expect(submissions).toHaveLength(0);
  fireEvent.change(screen.getByRole("combobox", { name: "Prompt sets" }), { target: { value: "2" } });
  fireEvent.click(start);
  expect(await screen.findByText(/^Running ·/)).toBeInTheDocument();
  expect(submissions).toEqual([{ sets: 2, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) }]);
  expect(await screen.findByText(/Stopped ·.+request cap prevented/, {}, { timeout: 4_000 })).toBeInTheDocument();
  expect(screen.getByText("openrouter / pinned/model")).toBeInTheDocument();
  expect(screen.getByText("$0.03 / $1.00")).toBeInTheDocument();
  expect(screen.getByRole("rowheader", { name: "Baseline" })).toBeInTheDocument();
  expect(screen.getAllByRole("cell", { name: "— (0/0)" })).toHaveLength(2);

  view.unmount();
  renderView(<LiveSensitivity />);
  expect(await screen.findByRole("rowheader", { name: "Baseline" })).toBeInTheDocument();
  expect(screen.getByText(/request cap prevented/)).toBeInTheDocument();
  expect(submissions).toHaveLength(1);
});

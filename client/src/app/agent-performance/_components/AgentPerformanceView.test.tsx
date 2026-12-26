import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentPerf, AgentPerfRow } from "@devdigest/shared";
import messages from "../../../../messages/en/agentPerformance.json";
import { AgentPerformanceView } from "./AgentPerformanceView";

const generalId = "c6d3b77e-5ee1-4211-b417-c8d40f725af9";
const end = "2025-03-10T00:00:00.000Z";
const period = { start: "2025-02-08T00:00:00.000Z", end };

function row(name: string, runs: number, accepted: number, dismissed: number): AgentPerfRow {
  const decisions = accepted + dismissed;
  return {
    key: name, agent_id: null, agent_name: name, detail_agent_id: null,
    runs, accepted, dismissed, decisions, accept_rate: decisions ? accepted / decisions : null,
    priced_runs: 0, total_cost_usd: null, avg_cost_usd: null, avg_latency_ms: null, last_run_at: null,
  };
}

const populated: AgentPerf = {
  period,
  summary: { runs: 14, priced_runs: 1, total_cost_usd: 0.25, decisions: 30, accepted: 17, dismissed: 13,
    avg_accept_rate: 17 / 30, most_active_agent: "General" },
  agents: [
    { ...row("General", 6, 4, 6), agent_id: generalId, detail_agent_id: generalId,
      priced_runs: 1, total_cost_usd: 0.25, avg_cost_usd: 0.25, avg_latency_ms: 900, last_run_at: end },
    row("Security", 3, 8, 2),
    row("One", 2, 1, 0),
    row("Nine", 2, 4, 5),
    row("Pending", 1, 0, 0),
  ],
  cost_by_agent: [{ key: "General", label: "General", value: 0.25 }],
  cost_by_model: [{ key: "unknown", label: null, value: 0.25 }],
};
const empty: AgentPerf = {
  period,
  summary: { runs: 0, priced_runs: 0, total_cost_usd: null, decisions: 0, accepted: 0, dismissed: 0,
    avg_accept_rate: null, most_active_agent: null },
  agents: [], cost_by_agent: [], cost_by_model: [],
};

function fakeApi(performance: (url: URL, init?: RequestInit) => Promise<Response>) {
  const read = vi.fn(performance);
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    const url = new URL(input);
    return url.pathname === "/workspace"
      ? Promise.resolve(Response.json({ workspaceId: "local-workspace" }))
      : read(url, init);
  });
  return read;
}

function mount() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<NextIntlClientProvider locale="en" timeZone="UTC" messages={{ agentPerformance: messages }}>
    <QueryClientProvider client={queryClient}><AgentPerformanceView /></QueryClientProvider>
  </NextIntlClientProvider>);
}

function tableOrder() {
  return screen.getAllByRole("rowheader").map((cell) => cell.textContent);
}

afterEach(() => vi.unstubAllGlobals());

describe("Agent Performance dashboard", () => {
  it("renders stored metrics and readable costs, then sorts only adequately sampled agents without more reads", async () => {
    const read = fakeApi(async () => Response.json(populated));
    mount();
    expect(screen.getByRole("status")).toHaveTextContent("Loading agent performance");
    const table = await screen.findByRole("table");
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.[0].searchParams.get("mode")).toBe("30d");
    expect(screen.getByText("30 decisions")).toBeVisible();
    expect(screen.getByText("1 of 14 runs priced")).toBeVisible();
    expect(screen.getByText("Most-active agent").parentElement).toHaveTextContent("General");
    expect(within(table).getByRole("link", { name: "View General" })).toHaveAttribute("href", `/agents/${generalId}`);
    expect(within(table).getByText("0 decisions")).toBeVisible();
    expect(within(table).getAllByText("Small sample")).toHaveLength(2);
    expect(screen.getByText("Unknown model")).toBeVisible();
    expect(screen.getByRole("heading", { name: "By agent" })).toBeVisible();
    expect(within(table).getByText("0.9s")).toBeVisible();
    expect(tableOrder()).toEqual(["General", "Security", "One", "Nine", "Pending"]);
    const sort = within(table).getByRole("button", { name: "Accept rate" });
    fireEvent.click(sort);
    expect(sort.closest("th")).toHaveAttribute("aria-sort", "descending");
    expect(tableOrder()).toEqual(["Security", "General", "One", "Nine", "Pending"]);
    fireEvent.click(sort);
    expect(sort.closest("th")).toHaveAttribute("aria-sort", "ascending");
    expect(tableOrder()).toEqual(["General", "Security", "One", "Nine", "Pending"]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("applies only valid custom dates and retries the same range after a failed read", async () => {
    let failCustom = true;
    const read = fakeApi(async (url) => {
      if (url.searchParams.get("mode") === "custom" && failCustom) return new Response(null, { status: 500 });
      return Response.json(empty);
    });
    mount();
    expect(await screen.findByText("No agent runs in this period.")).toBeVisible();
    const picker = screen.getByRole("combobox", { name: "Date range" });
    fireEvent.change(picker, { target: { value: "custom" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter valid dates");
    expect(read).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(picker).toHaveValue("30d");
    fireEvent.change(picker, { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2025-03-09" } });
    fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2025-03-09" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(await screen.findByText("Could not load agent performance.")).toBeVisible();
    const custom = read.mock.calls[1]?.[0].searchParams;
    expect(custom?.get("start")).toBe(new Date("2025-03-09T00:00:00").toISOString());
    expect(custom?.get("end")).toBe(new Date("2025-03-10T00:00:00").toISOString());
    if (Intl.DateTimeFormat().resolvedOptions().timeZone === "America/New_York") {
      expect(custom?.get("start")).toBe("2025-03-09T05:00:00.000Z");
      expect(custom?.get("end")).toBe("2025-03-10T04:00:00.000Z");
    }
    failCustom = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No agent runs in this period.")).toBeVisible();
    expect(read.mock.calls[2]?.[0].search).toBe(read.mock.calls[1]?.[0].search);
    expect(picker).toHaveValue("custom");
  });

  it("keeps a delayed response from replacing the current period and reads a larger result in one request", async () => {
    let finishPrevious: ((response: Response) => void) | undefined;
    const old = new Promise<Response>((resolve) => { finishPrevious = resolve; });
    const large = { ...populated, agents: [...populated.agents,
      ...Array.from({ length: 50 }, (_, index) => row(`Inactive ${index}`, 0, 0, 0)),
    ] };
    const read = fakeApi((url) => url.searchParams.get("mode") === "30d" ? old : Promise.resolve(Response.json(large)));
    mount();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1d" } });
    expect(await screen.findByRole("rowheader", { name: "Inactive 49" })).toBeVisible();
    await act(async () => finishPrevious?.(Response.json(empty)));
    expect(screen.getByRole("table")).toBeVisible();
    expect(screen.getByRole("combobox")).toHaveValue("1d");
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
});

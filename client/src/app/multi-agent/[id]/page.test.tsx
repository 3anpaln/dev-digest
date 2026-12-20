import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { FindingRecord, GroupedReview, RunTrace } from "@devdigest/shared";
import prReview from "../../../../messages/en/prReview.json";
import runs from "../../../../messages/en/runs.json";
import GroupedResultsPage from "./page";

vi.mock("next/navigation", () => ({ useParams: () => ({ id: "group" }) }));
vi.mock("@/components/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Multi-Agent Review results", () => {
  it("keeps findings after a child fails and opens the selected child trace in each layout", async () => {
    const finding: FindingRecord = {
      id: "finding-1", review_id: "review-1", title: "Validate request payload",
      severity: "WARNING", category: "bug", file: "src/config.ts", start_line: 11, end_line: 11,
      rationale: "The payload can be empty.", suggestion: "Check for an empty payload.",
      confidence: 0.95, accepted_at: null, dismissed_at: null,
    };
    const result: GroupedReview = {
      id: "group", pr_id: "pr", pr_number: 482, repo_id: "repo",
      children: [
        { run_id: "run-a", agent_id: "agent-a", agent_name: "General Reviewer", status: "done", cost_usd: 0, error: null, findings: [finding] },
        { run_id: "run-b", agent_id: "agent-b", agent_name: "Security Reviewer", status: "failed", cost_usd: null, error: "Provider unavailable", findings: [] },
      ],
      groups: [{ members: [{ run_id: "run-a", finding }], conflict: false }],
    };
    const traceFor = (runId: string): RunTrace => ({
      config: { agent: runId, version: "1", provider: "openai", model: "test", pr: 482, source: "local" },
      stats: { duration_ms: 10, tokens_in: 2, tokens_out: 1, findings: 0, grounding: "0/0 passed" },
      prompt_assembly: { system: "Review", skills: null, memory: null, specs: null, user: "Review this PR" },
      tool_calls: [], raw_output: `Output for ${runId}`, memory_pulled: [], specs_read: [],
      log: [{ t: "00.10", kind: "info", msg: `Saved log for ${runId}` }],
    });
    const fetch = vi.fn(async (url: string, options?: RequestInit) => {
      if (url.endsWith("/multi-agent-runs/group")) return Response.json(result);
      if (url.endsWith("/runs/run-a/trace")) return Response.json(traceFor("run-a"));
      if (url.endsWith("/runs/run-b/trace")) return Response.json(traceFor("run-b"));
      if (url.endsWith("/findings/finding-1/accept") && options?.method === "POST") {
        finding.accepted_at = "2026-12-19T12:00:00.000Z";
        return Response.json({ finding });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetch);
    const query = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
    render(<QueryClientProvider client={query}>
      <NextIntlClientProvider locale="en" messages={{ prReview, runs }}>
        <GroupedResultsPage />
      </NextIntlClientProvider>
    </QueryClientProvider>);

    expect(await screen.findByText("Provider unavailable")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Run history" })).toHaveAttribute("href", "/multi-agent/history");
    expect(screen.getByText("done")).toBeInTheDocument();
    expect(screen.getByText("$0.00")).toBeInTheDocument();
    const generalAccent = screen.getByRole("heading", { name: "General Reviewer" })
      .closest("[data-agent-accent]")?.getAttribute("data-agent-accent");
    expect(generalAccent).toBeTruthy();
    expect(screen.queryByText("did not flag")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show only conflicts" }));
    expect(screen.getByText("No conflicts yet.")).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: "View trace" })[0]!);
    expect(await screen.findByText(/done · run-a/)).toBeInTheDocument();
    expect(await screen.findByText("Configuration")).toBeInTheDocument();
    fireEvent.click(screen.getByText("log"));
    expect(screen.getByText("Saved log for run-a")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    fireEvent.click(screen.getByRole("button", { name: "Tabs" }));
    const generalTab = screen.getByRole("tab", { name: "General Reviewer" });
    expect(generalTab).toHaveAttribute("aria-selected", "true");
    expect(generalTab).toHaveAttribute("data-agent-accent", generalAccent);
    const panel = screen.getByRole("tabpanel");
    fireEvent.click(within(panel).getByRole("button", { name: "Expand finding" }));
    expect(within(panel).getByText("The payload can be empty.")).toBeInTheDocument();
    const learn = within(panel).getByRole("button", { name: "Learn" });
    expect(learn).toBeDisabled();
    expect(learn).toHaveAccessibleDescription("Learn will be available when Developer Zone Memory is ready.");
    fireEvent.click(within(panel).getByRole("button", { name: "Accept" }));
    expect(await within(panel).findByText("accepted")).toBeInTheDocument();

    fireEvent.keyDown(generalTab, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Security Reviewer" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(within(panel).getByRole("button", { name: "View trace" }));
    expect(await screen.findByText(/failed · run-b/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("log"));
    expect(await screen.findByText("Saved log for run-b")).toBeInTheDocument();
    expect(screen.queryByText("Saved log for run-a")).not.toBeInTheDocument();
  });
});

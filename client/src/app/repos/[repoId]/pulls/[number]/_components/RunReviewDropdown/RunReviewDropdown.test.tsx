import React from "react";
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../../../../messages/en/prReview.json";
import { RunReviewDropdown } from "./RunReviewDropdown";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Run Review picker", () => {
  it("edits the defaults, shows partial estimates, and submits the current selection", async () => {
    const estimate = { provider: "openai", model: "test", duration_ms: 2000, cost_usd: 0 };
    const fetch = vi.fn(async (_url: string, options?: RequestInit) => Response.json(options?.method === "POST"
      ? { multi_agent_run_id: "group-1", runs: [] }
      : [
        { ...estimate, id: "general", name: "General Reviewer" },
        { ...estimate, id: "performance", name: "Performance Reviewer" },
        { ...estimate, id: "security", name: "Security Reviewer", duration_ms: null, cost_usd: null },
        { ...estimate, id: "other", name: "Other Reviewer" },
      ]));
    vi.stubGlobal("fetch", fetch);
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={query}>
      <NextIntlClientProvider locale="en" messages={{ prReview: messages }}>
        <RunReviewDropdown prId="pr1" />
      </NextIntlClientProvider>
    </QueryClientProvider>);
    fireEvent.click(screen.getByText("Run Review"));
    const general = await screen.findByRole("checkbox", { name: /General Reviewer/ });
    expect(general).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Performance Reviewer/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Security Reviewer/ })).toBeChecked();
    expect(screen.getByText("Known cost: $0.00 (2 of 3 agents)")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    expect(screen.getByRole("button", { name: "Run multi-agent review (0)" })).toBeDisabled();
    fireEvent.click(general);
    fireEvent.click(screen.getByRole("checkbox", { name: /Other Reviewer/ }));
    expect(screen.getByText("Parallel duration: 2 s")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Run multi-agent review (2)" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/multi-agent/group-1"));
    const post = fetch.mock.calls.find(([, options]) => options?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ agentIds: ["general", "other"] });
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PrIntentRecord } from "@devdigest/shared";
import { IntentCard } from "./IntentCard";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows saved scope and missing evidence, then displays the refreshed intent", async () => {
  const saved: PrIntentRecord = {
    pr_id: "pr-1",
    summary: "Add rate limiting.",
    in_scope: ["Public API"],
    out_of_scope: ["Authentication changes"],
    confidence: "low",
    model: "openrouter/flash",
    classified_at: "2026-11-29T12:00:00Z",
    stale: true,
    sources: [{ kind: "document", status: "unavailable", reference: "example.com/spec" }],
  };
  const refreshed = {
    ...saved,
    summary: "Limit requests to 100 per minute. ".repeat(10).trim(),
    stale: false,
    confidence: "high",
    sources: [{ kind: "document", status: "used", reference: "example.com/spec" }],
  };
  // jsdom does not calculate how much text fits inside the preview.
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
    return this.textContent === refreshed.summary ? 360 : 0;
  });
  const fetch = vi.fn(async (_: string, options?: RequestInit) =>
    Response.json(options?.method === "POST" ? refreshed : saved));
  vi.stubGlobal("fetch", fetch);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <IntentCard prId="pr-1" reviewRunning={false} revision="old" />
    </QueryClientProvider>,
  );

  expect(await screen.findByText("Add rate limiting.")).toBeVisible();
  expect(screen.getByText("low confidence")).toBeVisible();
  expect(screen.getByText("Authentication changes")).toBeVisible();
  expect(screen.getByText("Unavailable")).toBeVisible();
  expect(screen.getByText(/earlier version/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Re-evaluate intent" }));
  expect(await screen.findByText(refreshed.summary)).toBeVisible();
  expect(screen.getByText("high confidence")).toBeVisible();
  expect(screen.queryByText(/earlier version/)).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/pulls/pr-1/intent"), expect.objectContaining({ method: "POST" }));

  const expand = screen.getByRole("button", { name: "Show more" });
  expect(expand).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(expand);
  expect(screen.getByRole("region", { name: "Intent summary" })).toHaveAttribute("tabindex", "0");
  const collapse = screen.getByRole("button", { name: "Show less" });
  expect(collapse).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(collapse);
  expect(screen.getByRole("button", { name: "Show more" })).toHaveAttribute("aria-expanded", "false");
});

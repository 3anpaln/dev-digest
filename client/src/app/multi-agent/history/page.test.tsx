import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import MultiAgentHistoryPage from "./page";

vi.mock("@/components/app-shell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("lists saved launches for the same PR and links each one to its own results", async () => {
  const run = { pr_number: 36, pr_title: "Export reviews", repo_full_name: "acme/project" };
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith("/multi-agent-runs")) {
      return Response.json({
        runs: [{ ...run, id: "newer", ran_at: "2026-12-19T12:00:00.000Z" }],
        next_cursor: "newer",
      });
    }
    if (url.endsWith("/multi-agent-runs?cursor=newer")) {
      return Response.json({
        runs: [{ ...run, id: "older", ran_at: "2026-12-19T11:00:00.000Z" }],
        next_cursor: null,
      });
    }
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  render(<QueryClientProvider client={queryClient}>
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={{}}>
      <MultiAgentHistoryPage />
    </NextIntlClientProvider>
  </QueryClientProvider>);

  expect(await screen.findByRole("link", { name: /#36.*Export reviews/ })).toHaveAttribute("href", "/multi-agent/newer");
  fireEvent.click(screen.getByRole("button", { name: "Load older runs" }));
  await waitFor(() => {
    expect(screen.getAllByRole("link", { name: /#36.*Export reviews/ }).map((link) => link.getAttribute("href")))
      .toEqual(["/multi-agent/newer", "/multi-agent/older"]);
  });
  expect(screen.queryByRole("button", { name: "Load older runs" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Configure run" })).toHaveAttribute("href", "/multi-agent");
});

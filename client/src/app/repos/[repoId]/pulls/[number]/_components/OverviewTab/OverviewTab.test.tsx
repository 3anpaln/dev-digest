import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type { BlastRadiusResponse } from "@devdigest/shared";
import blast from "../../../../../../../../messages/en/blast.json";
import { OverviewTab } from "./OverviewTab";

const indexedSha = "a".repeat(40);
const prHeadSha = "b".repeat(40);
const empty: BlastRadiusResponse = {
  changed_symbols: [],
  downstream: [],
  summary: "0 symbols, 0 callers, 0 endpoints, 0 cron jobs",
  counts: { symbols: 0, callers: 0, endpoints: 0, crons: 0 },
  index_status: "full",
  degraded: false,
  reason: null,
  indexed_sha: indexedSha,
  pr_files_complete: true,
};
const populated: BlastRadiusResponse = {
  ...empty,
  changed_symbols: [
    { name: "rateLimit", file: "src/helper.ts", kind: "function" },
    { name: "bucketKey", file: "src/helper.ts", kind: "function" },
  ],
  downstream: [
    {
      symbol: "rateLimit",
      symbol_file: "src/helper.ts",
      callers: [
        { name: "items", file: "src/api/items.ts", line: 23 },
        { name: "reset", file: "src/jobs/reset buckets.ts", line: 8 },
      ],
      endpoints_affected: ["GET /api/items"],
      crons_affected: ["0 * * * *"],
    },
    {
      symbol: "bucketKey",
      symbol_file: "src/helper.ts",
      callers: [{ name: "reset", file: "src/jobs/reset buckets.ts", line: 12 }],
      endpoints_affected: [],
      crons_affected: ["0 * * * *"],
    },
  ],
  summary: "2 symbols, 3 callers, 1 endpoint, 1 cron job",
  counts: { symbols: 2, callers: 3, endpoints: 1, crons: 1 },
};
const partial = {
  ...populated,
  index_status: "partial",
  degraded: true,
  reason: "index_partial",
} satisfies BlastRadiusResponse;

function renderOverview() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={{ blast }}>
        <OverviewTab prBody={null} prId="pr-id" revision={prHeadSha} repoId="repo-id" repoFullName="acme/payments-api" />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("shows the ranked impact tree on an Overview without a description and links to indexed lines", async () => {
  const fetch = vi.fn(async () => Response.json(populated));
  vi.stubGlobal("fetch", fetch);
  renderOverview();

  expect(screen.getByRole("heading", { name: "Blast radius" })).toBeVisible();
  expect(screen.getByText("Loading blast radius…")).toBeVisible();
  const summary = await screen.findByRole("list", { name: "Impact summary" });
  expect(within(summary).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "2 modified symbols", "3 callers", "1 HTTP endpoint", "1 cron job",
  ]);
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/pulls/pr-id/blast"), expect.anything());
  const first = screen.getByRole("button", { name: /rateLimit/ });
  const next = screen.getByRole("button", { name: /bucketKey/ });
  expect(first).toHaveAttribute("aria-expanded", "true");
  expect(next).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("link", { name: "src/api/items.ts:23" })).toHaveAttribute(
    "href",
    `https://github.com/acme/payments-api/blob/${indexedSha}/src/api/items.ts#L23`,
  );
  expect(within(screen.getByRole("list", { name: "HTTP endpoints" })).getByText("GET /api/items")).toBeVisible();
  expect(within(screen.getByRole("list", { name: "Cron jobs" })).getByText("0 * * * *")).toBeVisible();
  fireEvent.click(next);
  expect(next).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("link", { name: "src/jobs/reset buckets.ts:12" })).toHaveAttribute(
    "href",
    `https://github.com/acme/payments-api/blob/${indexedSha}/src/jobs/reset%20buckets.ts#L12`,
  );
});

it("switches from Tree to a file-linked Graph using the same impact response", async () => {
  const fetch = vi.fn(async () => Response.json({
    ...populated,
    caller_file_facts: [
      { file: "src/api/items.ts", endpoints: ["GET /api/items"], crons: [] },
      { file: "src/jobs/reset buckets.ts", endpoints: [], crons: ["0 1 * * *"] },
    ],
  } satisfies BlastRadiusResponse));
  vi.stubGlobal("fetch", fetch);
  renderOverview();

  const tree = await screen.findByRole("button", { name: "Tree" });
  expect(tree).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: /bucketKey/ }));
  fireEvent.click(screen.getByRole("button", { name: "Graph" }));
  const details = screen.getByRole("region", { name: "Blast radius details" });
  expect(details).toHaveAttribute("tabindex", "0");
  expect(within(details).queryByRole("button", { name: /rateLimit/ })).not.toBeInTheDocument();
  const graph = within(details).getByRole("group", { name: "Blast radius graph" });
  const [apiFile, cronFile] = within(graph).getAllByRole("list", { name: "Caller files" })[0]!.children;
  expect(within(apiFile as HTMLElement).getByText("GET /api/items")).toBeVisible();
  expect(within(apiFile as HTMLElement).queryByText("0 1 * * *")).not.toBeInTheDocument();
  expect(within(cronFile as HTMLElement).getByText("0 1 * * *")).toBeVisible();
  expect(within(cronFile as HTMLElement).queryByText("GET /api/items")).not.toBeInTheDocument();
  expect(within(graph).getByRole("link", { name: "items:23" })).toHaveAttribute(
    "href", `https://github.com/acme/payments-api/blob/${indexedSha}/src/api/items.ts#L23`,
  );

  fireEvent.change(within(graph).getByRole("combobox", { name: "Changed symbol" }), {
    target: { value: JSON.stringify(["src/helper.ts", "bucketKey"]) },
  });
  expect(within(graph).queryByRole("link", { name: "items:23" })).not.toBeInTheDocument();
  expect(within(graph).getByRole("link", { name: "reset:12" })).toBeVisible();
  fireEvent.click(tree);
  expect(screen.getByRole("button", { name: /bucketKey/ })).toHaveAttribute("aria-expanded", "true");
  expect(fetch).toHaveBeenCalledTimes(1);
});

const unused = {
  symbol: "unusedHelper",
  symbol_file: "src/helper.ts",
  callers: [],
  endpoints_affected: [],
  crons_affected: [],
};

it("shares the zero-caller filter between Tree and Graph without changing summary totals", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    ...populated,
    downstream: [...populated.downstream, unused],
    counts: { ...populated.counts, symbols: 3 },
  })));
  renderOverview();

  const filter = await screen.findByRole("checkbox", { name: "Show symbols without indexed callers (1)" });
  expect(filter).not.toBeChecked();
  expect(screen.getByRole("list", { name: "Impact summary" })).toHaveTextContent("3 modified symbols");
  expect(screen.queryByRole("button", { name: /unusedHelper/ })).not.toBeInTheDocument();
  fireEvent.click(filter);
  expect(screen.getByRole("button", { name: /unusedHelper/ })).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Graph" }));
  const selector = screen.getByRole("combobox", { name: "Changed symbol" });
  expect(within(selector).getByRole("option", { name: /unusedHelper/ })).toBeInTheDocument();
  fireEvent.change(selector, { target: { value: JSON.stringify([unused.symbol_file, unused.symbol]) } });
  const graph = screen.getByRole("group", { name: "Blast radius graph" });
  expect(within(graph).getByText("No indexed callers found for this symbol.")).toBeVisible();
  fireEvent.click(filter);
  expect(within(selector).queryByRole("option", { name: /unusedHelper/ })).not.toBeInTheDocument();
  expect(selector).toHaveDisplayValue("rateLimit · src/helper.ts");
});

it("keeps the empty state and reveal control when all symbols have zero indexed callers", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    ...empty,
    downstream: [unused],
    counts: { ...empty.counts, symbols: 1 },
  })));
  renderOverview();

  const filter = await screen.findByRole("checkbox", { name: "Show symbols without indexed callers (1)" });
  expect(screen.getByText("No downstream callers found for this pull request.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Graph" }));
  expect(screen.getByText("No downstream callers to graph.")).toBeVisible();
  fireEvent.click(filter);
  const graph = screen.getByRole("group", { name: "Blast radius graph" });
  expect(within(graph).getByText("No indexed callers found for this symbol.")).toBeVisible();
});

it("shows older responses' runtime facts at the symbol level in Graph", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(populated)));
  renderOverview();
  fireEvent.click(await screen.findByRole("button", { name: "Graph" }));
  const graph = screen.getByRole("group", { name: "Blast radius graph" });
  expect(within(graph).getByText("Impact for this symbol")).toBeVisible();
  expect(within(graph).getByRole("list", { name: "Caller files" })).not.toHaveTextContent("GET /api/items");
  expect(within(graph).getByText("GET /api/items")).toBeVisible();
});

it("distinguishes a request failure, a complete empty map, and incomplete data", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({}, { status: 500 }))
    .mockResolvedValueOnce(Response.json(empty))
    .mockResolvedValueOnce(Response.json({
      ...empty,
      index_status: "degraded",
      degraded: true,
      reason: "flag_off",
      pr_files_complete: false,
    }));
  vi.stubGlobal("fetch", fetch);
  const overview = renderOverview();

  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load blast radius.");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No downstream callers found for this pull request.")).toBeVisible();

  overview.unmount();
  renderOverview();
  expect(await screen.findByText("Repository indexing is disabled.")).toBeVisible();
  expect(screen.getByText(/pull request file list is incomplete/)).toBeVisible();
  expect(screen.queryByText(/No downstream callers found/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Resync index" })).not.toBeInTheDocument();
});

it("keeps partial results during resync and reloads the map after index publication", async () => {
  let queued = false;
  let observedPublishing = false;
  let published = false;
  const fetch = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/index-state")) {
      if (!queued) return Response.json({ updatedAt: "2026-12-01T10:00:00.000Z" });
      if (!observedPublishing) {
        observedPublishing = true;
        return Response.json({ updatedAt: "2026-12-01T11:00:00.000Z", publishing: true });
      }
      published = true;
      return Response.json({ updatedAt: "2026-12-01T11:00:00.000Z", publishing: false });
    }
    if (url.endsWith("/resync") && options?.method === "POST") {
      queued = true;
      return Response.json({ jobId: "job-id" }, { status: 202 });
    }
    return Response.json(published ? populated : partial);
  });
  vi.stubGlobal("fetch", fetch);
  renderOverview();

  const button = await screen.findByRole("button", { name: "Resync index" });
  expect(screen.getByText(/The repository index is incomplete/)).toBeVisible();
  fireEvent.click(button);
  expect(await screen.findByText("Waiting for index resync…")).toBeVisible();
  expect(button).toBeDisabled();
  expect(screen.getByRole("link", { name: "src/api/items.ts:23" })).toBeVisible();
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/repos/repo-id/resync"), expect.objectContaining({ method: "POST" }));
  await waitFor(() => {
    expect(published).toBe(true);
    expect(screen.queryByText(/The repository index is incomplete/)).not.toBeInTheDocument();
  }, { timeout: 5000 });
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/blast"))).toHaveLength(2);
});

it("lets the user retry an unqueued resync and reports when completion cannot be confirmed", async () => {
  let attempts = 0;
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith("/index-state")) return Response.json({ updatedAt: "2026-12-01T10:00:00.000Z" });
    if (url.endsWith("/resync")) {
      attempts += 1;
      return Response.json(attempts === 1 ? { degraded: true } : { jobId: "job-id" }, { status: 202 });
    }
    return Response.json(partial);
  });
  vi.stubGlobal("fetch", fetch);

  const setTimeout = window.setTimeout.bind(window);
  let expire: (() => void) | undefined;
  vi.spyOn(window, "setTimeout").mockImplementation((handler, timeout, ...args) => {
    if (timeout === 150_000 && typeof handler === "function") expire = () => handler();
    return setTimeout(handler, timeout, ...args) as unknown as ReturnType<typeof globalThis.setTimeout>;
  });
  renderOverview();

  const button = await screen.findByRole("button", { name: "Resync index" });
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not queue the index resync.");
  expect(button).toBeEnabled();
  fireEvent.click(button);
  expect(await screen.findByText("Waiting for index resync…")).toBeVisible();
  await vi.waitFor(() => expect(expire).toBeDefined());
  act(() => expire?.());
  expect(screen.getByText("Index resync completion could not be confirmed.")).toBeVisible();
  expect(button).toBeEnabled();
});

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectContextEstimateInput } from "@devdigest/shared";
import messages from "../../../messages/en/context.json";
import { ProjectAttachmentSelector } from "./AttachmentSelector";

const first = "docs/architecture.md";
const second = "specs/architecture.md";
const outside = "specs/retained.md";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps filtered and capped attachments ordered and ignores a delayed estimate from another model", async () => {
  let previousEstimate: ((response: Response) => void) | undefined;
  let previousSignal: AbortSignal | undefined;
  let busyRequests = 0;
  const savedOrders: string[][] = [];
  const catalog = {
    revision: "default-sha",
    capped: true,
    can_edit: true,
    documents: [{ path: first, type: "Docs" }, { path: second, type: "Specs" }],
  };
  const estimates = ({ paths }: ProjectContextEstimateInput, tokens: number) => Response.json({
    revision: catalog.revision, tokens, estimated: false, input_limit: 10_000, advisory_threshold: 1_000,
    documents: paths.map((path) => ({ path, tokens: 2 })), issues: [],
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit = {}) => {
    const endpoint = new URL(url).pathname;
    if (endpoint.endsWith("/attachments/agent/agent")) {
      if (options.method !== "PUT") return Response.json({ paths: [outside] });
      const { paths } = JSON.parse(String(options.body)) as { paths: string[] };
      savedOrders.push(paths);
      if (savedOrders.length === 1) return Response.json({ error: { message: "Unable to save attachments" } }, { status: 500 });
      return Response.json({ paths });
    }
    if (endpoint.endsWith("/estimate")) {
      const input = JSON.parse(String(options.body)) as ProjectContextEstimateInput;
      if (input.model === "old" && input.paths.length === 3) {
        previousSignal = options.signal ?? undefined;
        return new Promise<Response>((resolve) => { previousEstimate = resolve; });
      }
      if (input.model === "unavailable") {
        return Response.json({ error: { message: "Reduce the selected context and try again." } }, { status: 422 });
      }
      if (input.model === "busy" && ++busyRequests === 1) {
        return Response.json({ error: { code: "project_context_estimate_busy", message: "Busy" } }, { status: 429 });
      }
      return estimates(input, input.model === "new" ? 2_345 : 11);
    }
    return Response.json(catalog);
  }));

  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const editor = (model: string) => (
    <QueryClientProvider client={cache}>
      <NextIntlClientProvider locale="en" messages={{ context: messages }}>
        <ProjectAttachmentSelector repoId="project" targetType="agent" targetId="agent" model={model} provider="openai" />
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
  const view = render(editor("old"));
  await screen.findByText("1 attached · 2 available");
  expect(screen.getByText("Outside the displayed catalog")).toBeVisible();
  fireEvent.click(screen.getByRole("checkbox", { name: `Attach ${first}` }));
  fireEvent.click(screen.getByRole("checkbox", { name: `Attach ${second}` }));
  await waitFor(() => expect(previousEstimate).toBeDefined());
  view.rerender(editor("new"));
  expect(await screen.findByText("2,345 tokens")).toBeVisible();
  expect(previousSignal?.aborted).toBe(true);
  await act(async () => previousEstimate?.(estimates({ paths: [outside, first, second] }, 99)));
  expect(screen.queryByText("99 tokens")).not.toBeInTheDocument();
  expect(screen.getByText(/above the 1,000-token advisory threshold/)).toBeVisible();
  view.rerender(editor("busy"));
  expect(await screen.findByText("11 tokens")).toBeVisible();
  expect(busyRequests).toBe(2);
  view.rerender(editor("unavailable"));
  expect(await screen.findByText("Reduce the selected context and try again.")).toBeVisible();
  expect(screen.queryByText("2,345 tokens")).not.toBeInTheDocument();
  view.rerender(editor("new"));

  fireEvent.change(within(view.container).getByRole("searchbox"), { target: { value: "no match" } });
  expect(await screen.findByText("No documents match your filter.")).toBeVisible();
  expect(screen.getByText(/5,000-document limit/)).toBeVisible();
  const order = within(screen.getByRole("list", { name: "Attachment order" }));
  fireEvent.click(order.getByRole("button", { name: `Move ${second} up` }));
  expect(screen.getByText(`${second} moved to position 2 of 3.`)).toBeInTheDocument();
  const save = screen.getByRole("button", { name: "Save attachments" });
  fireEvent.click(save);
  expect(await screen.findByText("Unable to save attachments")).toBeVisible();
  expect(order.getByText(`2. ${second}`)).toBeVisible();
  fireEvent.click(save);
  expect(await screen.findByText("Attachments saved.")).toBeVisible();
  expect(savedOrders).toEqual([[outside, second, first], [outside, second, first]]);
});

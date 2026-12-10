import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Blob as NodeBlob } from "node:buffer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectContextCatalog, ProjectContextDraftInput } from "@devdigest/shared";
import messages from "../../../../../../messages/en/context.json";
import { ProjectContextLibrary } from "./ProjectContextLibrary";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("groups published documents, shows their users and totals, and refreshes the library in place", async () => {
  const docs = { path: "docs/guide.md", type: "Docs", used_by: [] };
  const specs = { path: "specs/guide.md", type: "Specs", used_by: [{ id: "a1", name: "Architecture Reviewer" }] };
  const initial: ProjectContextCatalog = {
    revision: "first", can_edit: false, capped: false, documents: [docs, specs],
    summary: { total_tokens: 14, counted_documents: 2, updated_at: "2026-12-06T12:00:00Z" },
  };
  const refreshed: ProjectContextCatalog = {
    ...initial, revision: "second", documents: [specs, { ...specs, path: "specs/new.md", used_by: [] }],
    summary: { total_tokens: 27, counted_documents: 2, updated_at: "2026-12-07T12:00:00Z" },
  };
  let attempts = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    const endpoint = new URL(url);
    if (endpoint.pathname.endsWith("/drafts")) return Response.json([]);
    if (endpoint.pathname.endsWith("/reindex") && options?.method === "POST") {
      if (++attempts === 1) return Response.json({ error: { message: "Catalog busy" } }, { status: 429 });
      return Response.json(refreshed);
    }
    return Response.json(initial);
  }));

  renderLibrary();
  const catalog = await screen.findByRole("region", { name: "Serializes as" });
  expect(within(within(catalog).getByRole("list", { name: "Docs" })).getByText(docs.path)).toBeVisible();
  const specGroup = within(catalog).getByRole("list", { name: "Specs" });
  fireEvent.click(within(specGroup).getByText("Used by 1 agent"));
  expect(within(specGroup).getByText("Architecture Reviewer")).toBeVisible();
  expect(screen.getByText("2 documents")).toBeVisible();
  expect(screen.getByText("Estimated 14 tokens")).toBeVisible();
  expect(screen.getByText(/Last updated/)).toHaveAttribute("dateTime", initial.summary?.updated_at);

  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "specs/" } });
  fireEvent.click(screen.getByRole("button", { name: "Refresh documents" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Catalog busy");
  expect(screen.getByText("Estimated 14 tokens")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Refresh documents" }));
  expect(await screen.findByRole("button", { name: "specs/new.md" })).toBeVisible();
  expect(screen.getByText("Published revision second")).toBeVisible();
  expect(screen.getByText("Estimated 27 tokens")).toBeVisible();
  expect(screen.getByText(/Last updated/)).toHaveAttribute("dateTime", refreshed.summary?.updated_at);
  expect(screen.getByRole("searchbox")).toHaveValue("specs/");
});

it("previews only the selected published path and keeps edited Markdown after a stale draft save", async () => {
  const target = "specs/rules.md";
  const markdown = "# Published spec\n\n![Remote](https://example.com/image.png)\n\n<iframe src='https://example.com'></iframe>";
  const requests: ProjectContextDraftInput[] = [];
  const drafts = [{ path: target, content: "# Saved spec", base_revision: "original-commit", version: 1 }];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit = {}) => {
    const endpoint = new URL(url);
    if (endpoint.pathname.endsWith("/drafts/document")) {
      return Response.json({ ...drafts[0], content: "Concurrent edit", version: 2 });
    }
    if (endpoint.pathname.endsWith("/drafts")) {
      if (options.method !== "PUT") return Response.json(drafts);
      const input = JSON.parse(String(options.body)) as ProjectContextDraftInput;
      requests.push(input);
      if (input.version !== 2) return Response.json({ error: { message: "Draft has changed" } }, { status: 409 });
      drafts[0] = { ...input, base_revision: "original-commit", version: 3 };
      return Response.json(drafts[0]);
    }
    if (endpoint.pathname.endsWith("/document")) {
      const path = endpoint.searchParams.get("path");
      return Response.json({ path, type: "Specs", content: path === target ? markdown : "# Other version",
        tokens: 6, estimated: false, revision: "synced-sha" });
    }
    return Response.json({ revision: "synced-sha", can_edit: true, capped: false,
      documents: [{ path: "docs/rules.md", type: "Docs" }, { path: target, type: "Specs" }] });
  }));
  const { container, unmount } = renderLibrary();
  await screen.findByRole("button", { name: "docs/rules.md" });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "specs/" } });
  expect(screen.queryByRole("button", { name: "docs/rules.md" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: target }));
  expect(await screen.findByRole("heading", { name: "Published spec" })).toBeVisible();
  expect(screen.getByText(/synced-sha · 6 tokens/)).toBeVisible();
  expect(container.querySelector("img, iframe")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(await screen.findByText("Draft based on revision original-commit")).toBeVisible();
  fireEvent.change(screen.getByRole("textbox", { name: "Markdown source" }), { target: { value: "# My updated spec\n" } });
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  expect(screen.getByRole("heading", { name: "My updated spec" })).toBeVisible();
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  expect(await screen.findByText("Draft has changed")).toBeVisible();
  expect(screen.getByRole("heading", { name: "My updated spec" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Load latest draft version and keep my edits" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  expect(await screen.findByText("Draft saved.")).toBeVisible();
  expect(requests.map(({ version, content }) => ({ version, content }))).toEqual([
    { version: 1, content: "# My updated spec\n" },
    { version: 2, content: "# My updated spec\n" },
  ]);
  unmount();
  renderLibrary();
  fireEvent.click(await screen.findByRole("button", { name: `Open draft for ${target}` }));
  expect(screen.getByRole("textbox", { name: "Markdown source" })).toHaveValue("# My updated spec\n");
});

it("validates an upload destination and downloads the full draft under its destination filename", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  const source = "# Uploaded draft\r\n\r\nPreserve the full source.\r\n";
  const target = "specs/uploaded.md";
  const validated: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit = {}) => {
    const endpoint = new URL(url).pathname;
    if (endpoint.endsWith("/drafts")) return Response.json([]);
    if (endpoint.endsWith("/drafts/validate")) {
      const { path } = JSON.parse(String(options.body)) as ProjectContextDraftInput;
      validated.push(path);
      return path === target
        ? Response.json({ path })
        : Response.json({ error: { message: "Choose a path in the configured roots." } }, { status: 422 });
    }
    return Response.json({ revision: "synced-sha", can_edit: true, capped: false, documents: [] });
  }));
  const createObjectURL = vi.fn((_blob: unknown) => "blob:project-context-draft");
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = createObjectURL;
    static revokeObjectURL = revokeObjectURL;
  });
  vi.stubGlobal("Blob", NodeBlob);
  let download: string | undefined;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    download = this.download;
  });

  renderLibrary();
  fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
  const upload = new File([], "uploaded.md", { type: "text/markdown" });
  Object.defineProperty(upload, "arrayBuffer", { value: () => new NodeBlob([source]).arrayBuffer() });
  fireEvent.change(screen.getByLabelText("Markdown file"), { target: { files: [upload] } });
  fireEvent.submit(screen.getByRole("button", { name: "Open draft" }).closest("form")!);
  expect(await screen.findByText("Choose a path in the configured roots.")).toBeVisible();
  fireEvent.change(screen.getByRole("textbox", { name: "Repository-relative path" }), { target: { value: target } });
  fireEvent.submit(screen.getByRole("button", { name: "Open draft" }).closest("form")!);
  expect(await screen.findByRole("heading", { name: target })).toBeVisible();
  expect(validated).toEqual(["uploaded.md", target]);
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  expect(screen.getByRole("heading", { name: "Uploaded draft" })).toBeVisible();

  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Download Markdown" }));
  expect(download).toBe("uploaded.md");
  const blob = createObjectURL.mock.calls[0]?.[0];
  expect(blob).toBeInstanceOf(NodeBlob);
  expect(await (blob as NodeBlob).text()).toBe(source);
  vi.advanceTimersByTime(1_000);
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:project-context-draft");
});

function renderLibrary() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={{ context: messages }}>
        <ProjectContextLibrary repoId="project" />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

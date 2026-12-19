import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { RunTrace } from "@devdigest/shared";
import messages from "../../../../../../../../messages/en/runs.json"; // apps/web/messages/en/runs.json

// Mock the trace hooks so the drawer renders without a query client / SSE.
const TRACE: RunTrace = {
  config: { agent: "Security", version: "1", provider: "openai", model: "gpt-4.1", pr: 482, source: "local" },
  stats: { duration_ms: 8200, tokens_in: 12000, tokens_out: 1500, cost_usd: 0.06, findings: 2, grounding: "2/2 passed" },
  prompt_assembly: { system: "You are a reviewer.", skills: "### skill", memory: null, specs: null, user: "Review PR #482" },
  tool_calls: [{ tool: "review_file", args: "src/config.ts", meta: "single-pass", ms: 1200 }],
  raw_output: '{"verdict":"request_changes"}',
  memory_pulled: [{ pr: 471, text: "rate-limit public endpoints" }],
  specs_read: [],
  log: [
    { t: "00.10", kind: "info", msg: "Starting review with agent Security" },
    { t: "00.90", kind: "result", msg: "Citation grounding: 2/2 passed" },
  ],
};

vi.mock("../../../../../../../lib/hooks/trace", () => ({
  useRunTrace: vi.fn(() => ({ data: TRACE, isLoading: false })),
}));
vi.mock("../../../../../../../lib/hooks/reviews", () => ({
  useRunEvents: () => ({ events: [], running: false }),
}));

import RunTraceDrawer from "./RunTraceDrawer";
import { TraceBody } from "./_components/TraceBody";
import { useRunTrace } from "../../../../../../../lib/hooks/trace";

afterEach(cleanup);

function renderWithIntl(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={{ runs: messages }}>
      <div data-theme="dark">{ui}</div>
    </NextIntlClientProvider>,
  );
}

describe("A5 Run Trace drawer (smoke)", () => {
  it("renders the trace tabs and stats", () => {
    renderWithIntl(<RunTraceDrawer runId="r1" agentName="Security" prNumber={482} onClose={() => {}} />);
    expect(screen.getByText("Configuration")).toBeInTheDocument();
    expect(screen.getByText("Stats")).toBeInTheDocument();
    expect(screen.getByText("2/2 passed")).toBeInTheDocument();
    expect(useRunTrace).toHaveBeenCalledWith("r1", true, false);
    const tile = screen.getByText("COST").parentElement!;
    expect(tile).toHaveTextContent("$0.06");
    expect(tile.previousElementSibling).toHaveTextContent("TOKENS");
    expect(tile.nextElementSibling).toHaveTextContent("FINDINGS");
    expect(screen.getByText("Tool calls")).toBeInTheDocument();
  });

  it("shows the skill names and versions in the recorded prompt order", () => {
    renderWithIntl(<TraceBody trace={{
      ...TRACE,
      skills_used: [{ id: "second", name: "Repository rules", version: 3 }, { id: "first", name: "Review rubric", version: 1 }],
    }} findings={[]} />);
    const names = within(screen.getByRole("list", { name: "Skills used" }))
      .getAllByRole("listitem").map((item) => item.textContent);
    expect(names).toEqual(["Repository rules v3", "Review rubric v1"]);
  });

  it("opens the exact dispatched Project Context block and individual document from the stored trace", () => {
    const path = "specs/review.md";
    const content = "# Rule\n\nUse <\\/untrusted> as an example.\n";
    const block = `## Project context\n<untrusted source="${path}">\n${content}\n</untrusted>`;
    renderWithIntl(<TraceBody trace={{
      ...TRACE,
      specs_read: [path],
      project_context: { revision: "base-sha", input_limit: null, advisory_threshold: null,
        block_tokens: { tokens: 38, estimated: true },
        documents: [{ path, content, tokens: 24, estimated: false }] },
      prompt_assembly: { ...TRACE.prompt_assembly, specs: block },
    }} findings={[]} />);
    expect(screen.getByText("base-sha")).toBeVisible();
    expect(screen.getByText("Unverified")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Prompt assembly" }));
    const expand = screen.getByRole("button", { name: "Project context — attached specs (untrusted)" });
    expect(screen.getByText("Estimated 38 tokens")).toBeVisible();
    expect(expand).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(expand);
    expect(expand).toHaveAttribute("aria-expanded", "true");
    expect(expand.closest("div")?.nextElementSibling?.textContent).toBe(block);
    const document = within(screen.getByRole("list", { name: "Attached documents" })).getByText(path);
    fireEvent.click(document.closest("summary")!);
    expect(document.closest("details")).toHaveAttribute("open");
    expect(document.closest("details")?.querySelector("pre")?.textContent).toBe(content);
  });

  it.each([true, false])("shows the captured block in an older trace (with token evidence: %s)", (hasEvidence) => {
    const path = "specs/review.md";
    const content = "# Rule";
    renderWithIntl(<TraceBody trace={{
      ...TRACE,
      specs_read: [path],
      ...(hasEvidence && { project_context: { revision: "base-sha", input_limit: null, advisory_threshold: null,
        documents: [{ path, content, tokens: 2, estimated: false }] } }),
      prompt_assembly: { ...TRACE.prompt_assembly, specs: `## Project context\n<untrusted source="${path}">\n${content}\n</untrusted>` },
    }} findings={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Prompt assembly" }));
    expect(screen.getByRole("button", { name: "Project context — attached specs (untrusted)" })).toBeVisible();
    if (hasEvidence) expect(screen.getByText("2 tokens in document text")).toBeVisible();
    else expect(screen.getByText(/Detail unavailable/)).toBeVisible();
  });

  it.each([
    [0, "$0.00"], [0.001, "<$0.01"], [null, "—"], [undefined, "—"],
  ] as const)("formats a trace cost of %s as %s", (cost_usd, expected) => {
    const trace = { ...TRACE, stats: { ...TRACE.stats, cost_usd } };
    renderWithIntl(<TraceBody trace={trace} findings={[]} />);
    expect(screen.getByText("COST").nextElementSibling).toHaveTextContent(expected);
  });

  it("keeps the selected child identity and saved log after cancellation", () => {
    renderWithIntl(<RunTraceDrawer runId="child-2" agentName="Security" prNumber={482}
      status="cancelled" onClose={() => {}} />);
    expect(screen.getByText(/cancelled · child-2/)).toBeInTheDocument();
    expect(useRunTrace).toHaveBeenCalledWith("child-2", true, true);
    fireEvent.click(screen.getByText("log"));
    expect(screen.getByText("Starting review with agent Security")).toBeInTheDocument();
  });

  it("switches to the live log tab", () => {
    renderWithIntl(<RunTraceDrawer runId="r1" agentName="Security" prNumber={482} onClose={() => {}} />);
    fireEvent.click(screen.getByText("log"));
    // LiveLogStream renders its filter input
    expect(screen.getByPlaceholderText("Filter log…")).toBeInTheDocument();
  });

  it("formats USD using the active locale", () => {
    render(
      <NextIntlClientProvider locale="de-DE" messages={{ runs: messages }}>
        <TraceBody trace={TRACE} findings={[]} />
      </NextIntlClientProvider>,
    );
    expect(screen.getByText("COST").nextElementSibling).toHaveTextContent("0,06 $");
  });
});

import type { Result } from "../runtime/run-claude.js";

export function formatTrace(label: string, result: Result, status = result.isError ? "ERROR" : "ok"): string {
  const { durationMs, toolCallCount } = result.metrics;
  const turns = `${result.numTurns} ${result.numTurns === 1 ? "turn" : "turns"}`;
  return [
    `trace: ${label} — ${status} (${turns})`,
    `  tools:     ${result.toolsUsed.join(", ") || "(none)"}`,
    `  subagents: ${result.subagents.join(", ") || "(none)"}`,
    ...(result.skillsInvoked.length ? [`  skills:    ${result.skillsInvoked.join(", ")}`] : []),
    `  reads:     ${result.filesRead.join(", ") || "(none)"}`,
    `  metrics:   ${turns} · ${durationMs}ms · ${toolCallCount} ${toolCallCount === 1 ? "tool call" : "tool calls"}`,
  ].join("\n");
}

export function formatTraceReport(label: string, result: Result, outcome: boolean, outputFile: string): string {
  const status = result.isError ? "ERROR" : outcome ? "ok" : "FAIL";
  return ["```text", formatTrace(label, result, status), "```", "", `[Full model response](./${outputFile})`, ""].join("\n");
}

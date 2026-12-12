/**
 * Human-readable run output. `logTrace` shows what a session DID (the trace workflow evals
 * assert on); `logVerdict` shows the judge's per-practice reasoning. Both no-op under EVAL_QUIET
 * so multi-run aggregation isn't drowned in per-run spam.
 */

import { RED, GREEN, YELLOW, DIM, RESET } from "../ansi.js";
import { QUIET } from "../config.js";
import type { Result } from "../runtime/run-claude.js";
import type { Verdict } from "../scoring/llm-judge.js";
import { formatTrace } from "./format-trace.js";

/**
 * Print what a session ACTUALLY did — tools, subagent(s), skills, files read, turns — plus a
 * short preview of its final text. The trace does not lie the way prose does.
 */
export function logTrace(label: string, result: Result): void {
  if (QUIET) return;
  const status = result.isError ? `${RED}ERROR${RESET}` : `${GREEN}ok${RESET}`;
  console.log(`\n  ${formatTrace(label, result, status).replace(/\n/g, "\n  ")}`);
  const preview = result.text.slice(0, 300).replace(/\n/g, " ");
  console.log(`    ${DIM}text: ${preview}${result.text.length > 300 ? "…" : ""}${RESET}`);
}

/** Print the judge's per-practice breakdown: score, PASS/FAIL, and the verbatim evidence quote. */
export function logVerdict(label: string, verdict: Verdict): void {
  if (QUIET) return;
  const pct = Math.round(verdict.score * 100);
  const scoreColor = verdict.score >= 1 ? GREEN : verdict.score > 0 ? YELLOW : RED;
  console.log(`\n  judge: ${label} — ${scoreColor}${verdict.passed}/${verdict.total} (${pct}%)${RESET}`);
  for (const r of verdict.results) {
    const mark = r.passed ? `${GREEN}PASS${RESET}` : `${RED}FAIL${RESET}`;
    console.log(`    [${mark}] ${r.practice}`);
    console.log(`      ${DIM}evidence: ${r.evidence || "(none)"}${RESET}`);
  }
}

/**
 * Content-tier runner selection for skill prompts, response-only agent cases, and judging.
 * The default is the Claude Agent SDK. OpenRouter and Codex use their runtimes directly.
 *
 * Tool-using cases are routed separately through the selected workflow or agent harness.
 */

import { EVAL_BACKEND } from "../config.js";
import { runClaude, type Result, type RunOptions } from "./run-claude.js";
import { runCodex } from "./run-codex.js";
import { runOpenRouter } from "./run-openrouter.js";

export function runContent(prompt: string, opts: RunOptions = {}): Promise<Result> {
  if (EVAL_BACKEND === "codex") return runCodex(prompt, opts);
  if (EVAL_BACKEND === "openrouter") return runOpenRouter(prompt, opts);
  return runClaude(prompt, opts);
}

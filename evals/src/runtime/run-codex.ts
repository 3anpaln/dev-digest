import { execFile } from "node:child_process";
import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { CODEX_DEFAULT_MODEL, EVAL_MODEL } from "../config.js";
import { REPO_ROOT } from "../artifacts/paths.js";
import { collectCodexDispatches, type CodexEvent } from "./codex-trace.js";
import { scrubSecrets } from "./env.js";
import type { Result, RunOptions } from "./run-claude.js";

const exec = promisify(execFile);
const EXEC_TIMEOUT_MS = 90_000;

/** Run one isolated content turn with the signed-in Codex CLI. */
export async function runCodex(prompt: string, opts: RunOptions = {}): Promise<Result> {
  return runCodexTurn(prompt, opts, false);
}

/** Run a delegation check against the project's registered Codex roles. */
export async function runCodexWorkflow(prompt: string, opts: RunOptions = {}): Promise<Result> {
  return runCodexTurn(prompt, opts, true);
}

async function runCodexTurn(prompt: string, opts: RunOptions, workflow: boolean): Promise<Result> {
  const model = opts.model ?? EVAL_MODEL;
  // Windows may resolve Codex to an npm .cmd shim. Keep its command line free of prompt text.
  if (!model || /[^\w.-]/.test(model) || model.startsWith("-")) {
    throw new Error(`Invalid Codex model ID: ${model}`);
  }

  const args = [
    "exec", "--json", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
    "--sandbox", "read-only", "--disable", "shell_tool", "--disable", "plugins", "--disable", "hooks",
    "--disable", "multi_agent_v2",
    "-c", "approval_policy=never", "-c", "web_search=disabled",
  ];
  if (workflow) {
    // Register the project role with user config disabled. The CLI loads its instructions from disk.
    args.push(
      "--enable", "multi_agent", "--disable", "apps", "--disable", "request_permissions_tool",
      "-c", "agents.test-writer.description='Writes and runs DevDigest tests on request.'",
      "-c", "agents.test-writer.config_file='.codex/agents/test-writer.toml'",
    );
  } else {
    args.push("--ephemeral");
  }
  if (model !== CODEX_DEFAULT_MODEL) args.push("--model", model);
  args.push("-");

  const env = scrubSecrets(process.env);
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  const fixtureDir = workflow ? undefined : await mkdtemp(join(tmpdir(), "devdigest-codex-eval-"));
  const cwd = fixtureDir ?? opts.cwd ?? REPO_ROOT;
  const started = Date.now();

  try {
    const options = { cwd, env, timeout: EXEC_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 };
    const execution = process.platform === "win32"
      ? exec("cmd.exe", ["/d", "/c", "codex", ...args], options)
      : exec("codex", args, options);
    // A startup failure may close stdin before the prompt is consumed. The process error below
    // carries the useful diagnostics in that case.
    execution.child.stdin?.on("error", () => {});
    execution.child.stdin?.end([
      opts.systemPrompt,
      workflow
        ? "This is a read-only delegation eval. Select the registered project agent role. Ask it for a brief plan in its reply. Finish after dispatch, without waiting for the agent or modifying files."
        : "Answer directly from the provided content. Do not use tools or read files.",
      prompt,
    ].filter(Boolean).join("\n\n"), "utf8");

    let stdout: string;
    try {
      ({ stdout } = await execution);
    } catch (error) {
      const failure = error as Error & { stdout?: string; stderr?: string; killed?: boolean };
      const events = parseEvents(failure.stdout ?? "").reverse();
      const detail = events.find(event => event.type === "turn.failed")?.error?.message ??
        events.find(event => event.type === "error")?.message;
      const message = failure.killed ? `timed out after ${EXEC_TIMEOUT_MS / 1000}s${detail ? `. ${detail}` : ""}` :
        detail ?? (failure.stderr?.trim() || failure.message);
      if (/could not find home directory/i.test(message)) {
        throw new Error("Codex cannot access its home directory from this shell. Use a terminal that can access your Codex login and confirm with 'codex login status' ('codex.cmd login status' for the PowerShell npm shim).", { cause: error });
      }
      throw new Error(`Codex CLI failed: ${message}`, { cause: error });
    }

    const events = parseEvents(stdout).reverse();
    const completed = events.find(event => event.type === "turn.completed");
    const text = events.find(event => event.type === "item.completed" && event.item?.type === "agent_message")?.item?.text;
    if (!completed || (!workflow && !text?.trim())) throw new Error("Codex CLI returned no completed evaluation response");
    const trace = workflow ? await collectCodexDispatches(events, started) : { subagents: [], spawnCount: 0 };

    return {
      text: text ?? "",
      toolsUsed: trace.spawnCount ? ["spawn_agent"] : [],
      subagents: trace.subagents,
      skillsInvoked: [],
      filesRead: [],
      numTurns: 1,
      isError: false,
      metrics: {
        durationMs: Date.now() - started,
        inputTokens: completed.usage?.input_tokens ?? 0,
        outputTokens: completed.usage?.output_tokens ?? 0,
        toolCallCount: trace.spawnCount,
      },
    };
  } finally {
    if (fixtureDir) await rmdir(fixtureDir);
  }
}

function parseEvents(stdout: string): CodexEvent[] {
  const events: CodexEvent[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith("{") || !line.endsWith("}")) continue;
    events.push(JSON.parse(line) as CodexEvent);
  }
  return events;
}

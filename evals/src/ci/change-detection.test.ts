import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

function detect(...files: string[]) {
  const stdout = execFileSync(process.execPath, [fileURLToPath(new URL("../../scripts/ci-detect.mjs", import.meta.url))], {
    encoding: "utf8",
    env: { ...process.env, CHANGED_FILES: files.join("\n"), GITHUB_OUTPUT: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return Object.fromEntries(stdout.trimEnd().split(/\r?\n/).map((line) => line.split("=")));
}

it("selects one shared agent suite for Claude and Codex edits and schedules the workflow", () => {
  expect(detect(".codex/agents/test-writer.toml")).toMatchObject({ agents: '["test-writer"]', run_workflow: "true" });
  expect(detect(".claude/agents/test-writer.md", ".codex/agents/test-writer.toml"))
    .toMatchObject({ agents: '["test-writer"]', run_workflow: "true" });
});

it("selects named skill suites and reports changed skills without a suite", () => {
  expect(detect(".claude/skills/researcher/SKILL.md", ".agents/skills/zod/SKILL.md"))
    .toMatchObject({ skills: '["researcher"]', skipped_skills: "zod", run_workflow: "false" });
  expect(detect(".agents/skills/unit-testing/SKILL.md")).toMatchObject({ skills: '["unit-testing"]' });
});

it("routes root and package guidance to workflow checks", () => {
  for (const file of ["AGENTS.md", "server/AGENTS.md", ".codex/config.toml"]) {
    expect(detect(file)).toMatchObject({ skills: "[]", agents: "[]", run_workflow: "true" });
  }
  expect(detect("client/src/app/eval/page.tsx")).toMatchObject({ run_workflow: "false" });
});

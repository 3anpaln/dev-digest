// Covers:
// - Successful dispatch is attributed to the registered role in the child's session metadata.
// - A persisted child of this run proves delegation even when stdout lacks a spawn event.
// - Failed spawns, other threads, and assistant claims are excluded from delegation evidence.
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { collectCodexDispatches, type CodexEvent } from "./codex-trace.js";

let sessionsDir: string;
beforeEach(async () => { sessionsDir = await mkdtemp(join(tmpdir(), "codex-trace-test-")); });
afterEach(async () => { await rm(sessionsDir, { recursive: true }); });

const thread: CodexEvent = { type: "thread.started", thread_id: "parent" };
const claim: CodexEvent = { type: "item.completed", item: { type: "agent_message", text: "Spawned test-writer" } };
const spawn: CodexEvent = {
  type: "item.completed",
  item: {
    type: "collab_tool_call", tool: "spawn_agent", status: "completed",
    sender_thread_id: "parent", receiver_thread_ids: ["child"],
  },
};

const started = Date.now();
async function writeRollout(id: string, parentId: string, role: string): Promise<void> {
  const date = new Date(started);
  const dateDir = join(sessionsDir, String(date.getFullYear()),
    String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0"));
  await mkdir(dateDir, { recursive: true });
  await writeFile(join(dateDir, `rollout-fixture-${id}.jsonl`), JSON.stringify({
    type: "session_meta",
    payload: {
      id,
      source: { subagent: { thread_spawn: { parent_thread_id: parentId, agent_role: role, agent_path: "/root/check" } } },
    },
  }) + "\n");
}

it("reports the child role rather than its displayed task name", async () => {
  await writeRollout("child", "parent", "test-writer");
  await expect(collectCodexDispatches([thread, spawn, claim], started, sessionsDir)).resolves.toEqual({
    subagents: ["test-writer"], spawnCount: 1,
  });
});

it("finds the current thread's persisted child when exec omits the spawn event", async () => {
  await writeRollout("child", "parent", "test-writer");
  await writeRollout("unrelated", "other-parent", "explorer");
  await writeRollout("grandchild", "child", "worker");

  await expect(collectCodexDispatches([thread, claim], started, sessionsDir)).resolves.toEqual({
    subagents: ["test-writer"], spawnCount: 1,
  });
});

it("ignores a failed spawn and a successful spawn from another thread", async () => {
  const failed = { ...spawn, item: { ...spawn.item!, status: "failed" } };
  const nested = { ...spawn, item: { ...spawn.item!, sender_thread_id: "other" } };

  await expect(collectCodexDispatches([thread, failed, nested, claim], Date.now(), sessionsDir)).resolves.toEqual({
    subagents: [], spawnCount: 1,
  });
});

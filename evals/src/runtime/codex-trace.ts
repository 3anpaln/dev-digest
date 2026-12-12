import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface CodexEvent {
  type: string;
  thread_id?: string;
  message?: string;
  error?: { message: string };
  item?: {
    type: string;
    text?: string;
    tool?: string;
    status?: string;
    sender_thread_id?: string;
    receiver_thread_ids?: string[];
  };
  usage?: { input_tokens: number; output_tokens: number };
}

interface SessionMeta {
  type: string;
  payload?: {
    id?: string;
    source?: { subagent?: { thread_spawn?: { parent_thread_id?: string; agent_role?: string } } };
  };
}

function datePath(timestamp: number): string {
  const day = new Date(timestamp);
  return join(String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0"));
}

async function rolloutsOn(day: string, sessionsDir: string): Promise<string[]> {
  const directory = join(sessionsDir, day);
  try {
    return (await readdir(directory)).filter(name => name.startsWith("rollout-")).map(name => join(directory, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function readSessionMeta(path: string): Promise<SessionMeta | undefined> {
  const file = await open(path, "r");
  try {
    for await (const line of file.readLines()) {
      const entry = JSON.parse(line) as SessionMeta;
      return entry.type === "session_meta" ? entry : undefined;
    }
  } finally {
    await file.close();
  }
}

async function readRecentSessionMeta(path: string, started: number): Promise<SessionMeta | undefined> {
  try {
    if ((await stat(path)).mtimeMs < started - 1_000) return;
    return await readSessionMeta(path);
  } catch (error) {
    // An unrelated session can be removed or still be writing its header.
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return;
    throw error;
  }
}

/** Verify the registered role from the child session, including on CLIs that omit spawn events. */
export async function collectCodexDispatches(
  events: CodexEvent[],
  started: number,
  sessionsDir = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions"),
): Promise<{ subagents: string[]; spawnCount: number }> {
  const thread = events.find(event => event.type === "thread.started")?.thread_id;
  if (!thread) throw new Error("Codex dispatch trace did not contain a thread ID");

  const spawns = events.filter(({ type, item }) => type === "item.completed" &&
    item?.type === "collab_tool_call" && item.tool === "spawn_agent" && item.sender_thread_id === thread);
  const receivers = new Set(spawns.flatMap(({ item }) => item?.status === "completed" ? (item.receiver_thread_ids ?? []) : []));
  // An eval can cross local midnight.
  const days = new Set([datePath(started), datePath(Date.now())]);
  const rollouts = (await Promise.all([...days].map(day => rolloutsOn(day, sessionsDir)))).flat();
  const subagents = new Set<string>();
  if (!receivers.size) {
    // Older CLIs can omit the spawn event even when the child persisted its metadata.
    let children = 0;
    for (const path of rollouts) {
      const meta = await readRecentSessionMeta(path, started);
      const id = meta?.payload?.id;
      const spawn = meta?.payload?.source?.subagent?.thread_spawn;
      if (!id || !path.endsWith(`-${id}.jsonl`) || spawn?.parent_thread_id !== thread) continue;
      children++;
      if (spawn.agent_role) subagents.add(spawn.agent_role);
    }
    return { subagents: [...subagents], spawnCount: Math.max(children, spawns.length) };
  }

  for (const id of receivers) {
    const rollout = rollouts.find(path => path.endsWith(`-${id}.jsonl`));
    if (!rollout) throw new Error(`Codex did not persist metadata for spawned thread ${id}`);
    const meta = await readSessionMeta(rollout);
    const spawn = meta?.payload?.source?.subagent?.thread_spawn;
    if (meta?.payload?.id !== id || spawn?.parent_thread_id !== thread) {
      throw new Error(`Codex returned invalid subagent metadata for thread ${id}`);
    }
    if (spawn.agent_role) subagents.add(spawn.agent_role);
  }
  return { subagents: [...subagents], spawnCount: spawns.length };
}

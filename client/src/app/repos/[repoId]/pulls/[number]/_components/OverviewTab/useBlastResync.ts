import { useEffect, useState } from "react";
import { useRepoIntelStatus, useResyncRepoIntel } from "../../../../../../../lib/hooks/repo-intel";

const observationMs = 150_000;

type ResyncState = { phase: "starting" | "failed" | "timeout" }
  | { phase: "waiting"; indexTimestamp: string };

export function useBlastResync(repoId: string, available: boolean, refresh: () => void) {
  const [resync, setResync] = useState<ResyncState | null>(null);
  const waiting = resync?.phase === "waiting" ? resync : null;
  const busy = resync?.phase === "starting" || waiting !== null;
  const { data: index, refetch } = useRepoIntelStatus(available || busy ? repoId : null, waiting !== null);
  const { mutateAsync } = useResyncRepoIntel(repoId);

  async function start() {
    setResync({ phase: "starting" });
    try {
      const baseline = await refetch({ throwOnError: true });
      if (!baseline.data) throw new Error("Missing index state");
      await mutateAsync();
      setResync({ phase: "waiting", indexTimestamp: baseline.data.updatedAt });
    } catch {
      setResync({ phase: "failed" });
    }
  }

  useEffect(() => {
    if (waiting && index && !index.publishing && Date.parse(index.updatedAt) > Date.parse(waiting.indexTimestamp)) {
      setResync(null);
      refresh();
    }
  }, [index, refresh, waiting]);

  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setResync({ phase: "timeout" }), observationMs);
    return () => window.clearTimeout(timer);
  }, [waiting]);

  return { start, busy, phase: resync?.phase };
}

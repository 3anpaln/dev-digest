/* hooks/trace.ts — A5 Run Trace. GET /runs/:id/trace returns the ENTIRE
   trace of one run as a single document (config + stats + prompt_assembly +
   tool_calls[] + raw_output + memory_pulled[] + full log). Registered by A2;
   A5 enriches the document it returns. Live events stream via useRunEvents
   (hooks/reviews.ts) — the drawer combines both. */
"use client";

import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "../api";
import type { RunTrace } from "@devdigest/shared";

export function useRunTrace(runId: string | null | undefined, enabled = true, waitForTrace = false) {
  return useQuery({
    queryKey: ["run-trace", runId],
    queryFn: () => api.get<RunTrace>(`/runs/${runId}/trace`),
    enabled: !!runId && enabled,
    retry: false,
    refetchInterval: ({ state }) =>
      waitForTrace && state.error instanceof ApiError && state.error.status === 404 ? 2000 : false,
  });
}

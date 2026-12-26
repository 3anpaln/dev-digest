"use client";

import { useQuery } from "@tanstack/react-query";
import type { AgentPerf, AgentPerformanceRange } from "@devdigest/shared";
import { apiFetch } from "../api";

export function useAgentPerformance(workspaceId: string | undefined, range: AgentPerformanceRange) {
  return useQuery({
    queryKey: ["agent-performance", workspaceId, range],
    enabled: !!workspaceId,
    staleTime: 0,
    retry: false,
    queryFn: ({ signal }) => apiFetch<AgentPerf>(
      `/agents/performance?${new URLSearchParams(range)}`,
      { signal },
    ),
  });
}

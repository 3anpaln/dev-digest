"use client";

import { useQuery } from "@tanstack/react-query";
import type { GroupedReview, ReviewAgentEstimate } from "@devdigest/shared";
import { apiFetch } from "../api";

export function useReviewEstimates(prId: string) {
  return useQuery({
    queryKey: ["review-estimates", prId],
    queryFn: ({ signal }) => apiFetch<ReviewAgentEstimate[]>(`/pulls/${prId}/review-estimates`, { signal }),
  });
}

export function useGroupedReview(id: string) {
  return useQuery({
    queryKey: ["grouped-review", id],
    queryFn: ({ signal }) => apiFetch<GroupedReview>(`/multi-agent-runs/${id}`, { signal }),
    refetchInterval: ({ state }) => state.data?.children.some((child) => child.status === "running") ? 2000 : false,
  });
}

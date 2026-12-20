"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { GroupedReview, GroupedReviewHistory, ReviewAgentEstimate } from "@devdigest/shared";
import { apiFetch } from "../api";

export const groupedReviewHistoryKey = ["grouped-review-history"] as const;

export function useGroupedReviewHistory() {
  return useInfiniteQuery({
    queryKey: groupedReviewHistoryKey,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => apiFetch<GroupedReviewHistory>(
      pageParam ? `/multi-agent-runs?cursor=${encodeURIComponent(pageParam)}` : "/multi-agent-runs",
      { signal },
    ),
    getNextPageParam: ({ next_cursor }) => next_cursor,
  });
}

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

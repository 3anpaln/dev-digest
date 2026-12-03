"use client";

import { useQuery } from "@tanstack/react-query";
import type { BlastRadiusResponse } from "@devdigest/shared";
import { api } from "../api";

export function useBlastRadius(prId: string, revision: string) {
  return useQuery({
    queryKey: ["blast-radius", prId, revision],
    queryFn: () => api.get<BlastRadiusResponse>(`/pulls/${prId}/blast`),
    // The resync observer refetches once the index finishes publishing.
    refetchOnReconnect: false,
  });
}

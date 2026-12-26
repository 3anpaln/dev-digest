"use client";

import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../api";

export function useWorkspace() {
  return useQuery({
    queryKey: ["eval-workspace"],
    queryFn: ({ signal }) => apiFetch<{ workspaceId: string }>("/workspace", { signal }),
    staleTime: 30_000,
  });
}

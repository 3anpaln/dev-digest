"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { L06Experiment, L06ExperimentView, L06Settings, L06SettingsView, L06Start } from "@devdigest/shared";
import { api, apiFetch } from "../api";
import { useEvalWorkspace } from "./evals";

const settingsKey = (workspaceId: string | undefined) => ["eval", workspaceId, "l06", "settings"] as const;
const experimentKey = (workspaceId: string | undefined) => ["eval", workspaceId, "l06", "experiment"] as const;

export const l06Active = (experiment: L06Experiment | null | undefined) =>
  experiment?.status === "queued" || experiment?.status === "running";

export function useL06Settings() {
  const workspaceId = useEvalWorkspace().data?.workspaceId;
  return useQuery({
    queryKey: settingsKey(workspaceId),
    enabled: !!workspaceId,
    queryFn: ({ signal }) => apiFetch<L06SettingsView>("/settings/l06", { signal }),
  });
}

export function useSaveL06Settings() {
  const queryClient = useQueryClient();
  const workspaceId = useEvalWorkspace().data?.workspaceId;
  const queryKey = settingsKey(workspaceId);
  return useMutation({
    mutationFn: (settings: L06Settings) => api.put<L06SettingsView>("/settings/l06", settings),
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    onSuccess: (saved) => queryClient.setQueryData(queryKey, saved),
  });
}

export function useL06Experiment() {
  const workspaceId = useEvalWorkspace().data?.workspaceId;
  return useQuery({
    queryKey: experimentKey(workspaceId),
    enabled: !!workspaceId,
    queryFn: ({ signal }) => apiFetch<L06ExperimentView>("/eval/l06", { signal }),
    refetchInterval: ({ state }) => l06Active(state.data?.experiment) ? 2_000 : false,
  });
}

export function useStartL06Experiment() {
  const queryClient = useQueryClient();
  const workspaceId = useEvalWorkspace().data?.workspaceId;
  const queryKey = experimentKey(workspaceId);
  return useMutation({
    mutationFn: (input: L06Start) => api.post<L06ExperimentView>("/eval/l06", input),
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    onSuccess: (started) => queryClient.setQueryData(queryKey, started),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
}

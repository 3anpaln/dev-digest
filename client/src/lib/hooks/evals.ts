"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  EvalCaseArchive, EvalCaseDetail, EvalCaseEdit, EvalCaseSummary, EvalConversion, EvalDatasetOwner, EvalDatasetRunDetail,
  EvalDatasetRunSummary, EvalFindingPreview, EvalManualCase, EvalManualCasePreview, EvalManualCasePreviewInput,
  EvalRunOptions, EvalRunPage, EvalRunPreview, EvalRunStart,
} from "@devdigest/shared";
import type { z } from "zod";
import { api, apiFetch } from "../api";

export function useEvalWorkspace() {
  return useQuery({
    queryKey: ["eval-workspace"],
    queryFn: ({ signal }) => apiFetch<{ workspaceId: string }>("/workspace", { signal }),
    staleTime: 30_000,
  });
}

function useEvalScope() {
  return useEvalWorkspace().data?.workspaceId;
}

function ownerPath(owner: EvalDatasetOwner | undefined) {
  return new URLSearchParams(owner ? { kind: owner.kind, id: owner.id } : {});
}

export const evalBusy = (run: Pick<EvalDatasetRunSummary, "status"> | undefined) =>
  run?.status === "queued" || run?.status === "running";

export function useEvalCases(owner: EvalDatasetOwner, poll = false) {
  const workspace = useEvalScope();
  return useQuery({
    queryKey: ["eval", workspace, "cases", owner],
    enabled: !!workspace,
    queryFn: ({ signal }) => apiFetch<EvalCaseSummary[]>("/eval/cases?" + ownerPath(owner).toString(), { signal }),
    refetchInterval: poll ? 3_000 : false,
  });
}

export function useEvalCase(id: string | undefined) {
  const workspace = useEvalScope();
  return useQuery({
    queryKey: ["eval", workspace, "case", id],
    enabled: !!id && !!workspace,
    queryFn: ({ signal }) => apiFetch<EvalCaseDetail>("/eval/cases/" + id, { signal }),
  });
}

export function useEvalRuns(owner?: EvalDatasetOwner) {
  const workspace = useEvalScope();
  return useInfiniteQuery({
    queryKey: ["eval", workspace, "runs", owner ?? null],
    enabled: !!workspace,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = ownerPath(owner);
      if (pageParam) params.set("cursor", pageParam);
      return apiFetch<EvalRunPage>("/eval/runs?" + params.toString(), { signal });
    },
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: (query) => query.state.data?.pages.some(({ runs }) => runs.some(evalBusy)) ? 2_000 : false,
  });
}

export function useEvalRun(id: string | undefined) {
  const workspace = useEvalScope();
  return useQuery({
    queryKey: ["eval", workspace, "run", id],
    enabled: !!id && !!workspace,
    queryFn: ({ signal }) => apiFetch<EvalDatasetRunDetail>("/eval/runs/" + id, { signal }),
    refetchInterval: (query) => evalBusy(query.state.data) ? 2_000 : false,
  });
}

export function useEvalReviewers(skillId: string | undefined) {
  const workspace = useEvalScope();
  return useQuery({
    queryKey: ["eval", workspace, "reviewers", skillId],
    enabled: !!workspace && !!skillId,
    queryFn: ({ signal }) => apiFetch<{ id: string; name: string }[]>("/skills/" + skillId + "/eval-reviewers", { signal }),
  });
}

export function useFindingEvalPreview(findingId: string | undefined) {
  const workspace = useEvalScope();
  return useQuery({
    queryKey: ["eval", workspace, "conversion", findingId],
    enabled: !!workspace && !!findingId,
    queryFn: ({ signal }) => apiFetch<EvalFindingPreview>("/findings/" + findingId + "/eval-case-preview", { signal }),
    staleTime: 0,
  });
}

type CaseWrite = { findingId: string; preview: z.infer<typeof EvalConversion> } |
  { manual: z.infer<typeof EvalManualCase> } | { id: string; edit: z.infer<typeof EvalCaseEdit> } |
  { id: string; confirm: number } | { id: string; archive: z.infer<typeof EvalCaseArchive> };

export function useManualCasePreview() {
  return useMutation({
    gcTime: 0,
    mutationFn: (input: EvalManualCasePreviewInput) =>
      api.post<EvalManualCasePreview>("/eval/cases/preview", input),
  });
}

export function useSaveEvalCase() {
  const qc = useQueryClient();
  const workspace = useEvalScope();
  return useMutation({
    mutationFn: (input: CaseWrite) => {
      if ("findingId" in input) return api.post<EvalCaseDetail>("/findings/" + input.findingId + "/eval-cases", input.preview);
      if ("manual" in input) return api.post<EvalCaseDetail>("/eval/cases", input.manual);
      if ("edit" in input) return api.patch<EvalCaseDetail>("/eval/cases/" + input.id, input.edit);
      if ("archive" in input) return api.patch<EvalCaseDetail>("/eval/cases/" + input.id + "/archive", input.archive);
      return api.post<EvalCaseDetail>("/eval/cases/" + input.id + "/confirm", { revision: input.confirm });
    },
    onSuccess: (saved) => {
      qc.setQueryData(["eval", workspace, "case", saved.id], saved);
      return qc.invalidateQueries({ queryKey: ["eval", workspace, "cases", saved.owner] });
    },
  });
}

export function useEvalPreview(agentId: string) {
  return useMutation({
    mutationFn: (options: EvalRunOptions) =>
      api.post<EvalRunPreview>("/agents/" + agentId + "/eval-runs/preview", options),
  });
}

export function useStartEvalRun(agentId: string) {
  const workspace = useEvalScope();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: z.infer<typeof EvalRunStart>) =>
      api.post<EvalDatasetRunSummary>("/agents/" + agentId + "/eval-runs", input),
    onSuccess: (run) => Promise.all([
      qc.invalidateQueries({ queryKey: ["eval", workspace, "runs"] }),
      qc.invalidateQueries({ queryKey: ["eval", workspace, "cases", run.owner] }),
    ]),
  });
}

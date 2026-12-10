"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  ProjectContextCatalog,
  ProjectContextDocument,
  ProjectContextDraft,
  ProjectContextDraftInput,
  ProjectContextEstimate,
  ProjectContextEstimateInput,
  ProjectContextSelection,
  ProjectContextTargetType,
} from "@devdigest/shared";
import { api, ApiError, apiFetch } from "../api";

const contextKey = (repoId: string) => ["project-context", repoId] as const;
const endpoint = (repoId: string) => `/repos/${encodeURIComponent(repoId)}/context`;
const libraryKey = (repoId: string) => [...contextKey(repoId), "catalog", "library"] as const;

export function invalidateProjectContextEstimates(cache: QueryClient) {
  return cache.invalidateQueries({ predicate: ({ queryKey }) =>
    queryKey[0] === "project-context" && queryKey[2] === "estimate",
  });
}

function withQuery(url: string, fields: Record<string, string | undefined>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) query.set(key, value);
  }
  return query.size ? `${url}?${query}` : url;
}

export function useProjectContextCatalog(repoId: string, pullId?: string) {
  return useQuery({
    queryKey: [...contextKey(repoId), "catalog", pullId],
    queryFn: ({ signal }) => apiFetch<ProjectContextCatalog>(withQuery(endpoint(repoId), { pullId }), { signal }),
    staleTime: 0,
  });
}

export function useProjectContextLibrary(repoId: string) {
  return useQuery({
    queryKey: libraryKey(repoId),
    queryFn: ({ signal }) => apiFetch<ProjectContextCatalog>(`${endpoint(repoId)}?view=library`, { signal }),
  });
}

export function useReindexProjectContext(repoId: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<ProjectContextCatalog>(`${endpoint(repoId)}/reindex`),
    onSuccess: async (data) => {
      await cache.cancelQueries({ queryKey: libraryKey(repoId) });
      cache.setQueryData(libraryKey(repoId), data);
      void cache.invalidateQueries({ queryKey: [...contextKey(repoId), "catalog", undefined], exact: true });
    },
  });
}

export function useProjectContextDocument(
  repoId: string,
  revision: string | undefined,
  path: string | null,
  model?: string,
  pullId?: string,
) {
  return useQuery({
    queryKey: [...contextKey(repoId), "document", revision, path, model, pullId],
    enabled: path !== null && revision !== undefined,
    queryFn: ({ signal }) => apiFetch<ProjectContextDocument>(
      withQuery(`${endpoint(repoId)}/document`, { path: path!, model, pullId }), { signal },
    ),
    retry: false,
    gcTime: 60_000,
  });
}

export function useProjectContextEstimate(repoId: string, revision: string | undefined, input: ProjectContextEstimateInput, enabled: boolean) {
  return useQuery({
    queryKey: [...contextKey(repoId), "estimate", revision, input],
    enabled: enabled && revision !== undefined,
    queryFn: ({ signal }) => apiFetch<ProjectContextEstimate>(`${endpoint(repoId)}/estimate`, {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    }),
    // An obsolete request may still be releasing its server-side estimate slot.
    retry: (attempt, error) => attempt < 3 && error instanceof ApiError && error.code === "project_context_estimate_busy",
    retryDelay: (attempt) => 100 * 2 ** attempt,
    gcTime: 15_000,
  });
}

const selectionKey = (repoId: string, type: ProjectContextTargetType, id: string) =>
  [...contextKey(repoId), "attachments", type, id] as const;
const selectionUrl = (repoId: string, type: ProjectContextTargetType, id: string) =>
  `${endpoint(repoId)}/attachments/${type}/${encodeURIComponent(id)}`;

export function useProjectContextSelection(repoId: string, type: ProjectContextTargetType, id: string) {
  return useQuery({
    queryKey: selectionKey(repoId, type, id),
    queryFn: ({ signal }) => apiFetch<ProjectContextSelection>(selectionUrl(repoId, type, id), { signal }),
  });
}

export function useSaveProjectContextSelection(repoId: string, type: ProjectContextTargetType, id: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (paths: string[]) => api.put<ProjectContextSelection>(selectionUrl(repoId, type, id), { paths }),
    onSuccess: (data) => {
      cache.setQueryData(selectionKey(repoId, type, id), data);
      void cache.invalidateQueries({ queryKey: libraryKey(repoId) });
      if (type === "skill") void cache.invalidateQueries({ queryKey: [...contextKey(repoId), "estimate"] });
    },
  });
}

const draftsKey = (repoId: string) => [...contextKey(repoId), "drafts"] as const;

export function useProjectContextDrafts(repoId: string) {
  return useQuery({
    queryKey: draftsKey(repoId),
    queryFn: ({ signal }) => apiFetch<ProjectContextDraft[]>(`${endpoint(repoId)}/drafts`, { signal }),
    retry: false,
  });
}

export function getProjectContextDraft(repoId: string, path: string) {
  return api.get<ProjectContextDraft>(withQuery(`${endpoint(repoId)}/drafts/document`, { path }));
}

export function validateProjectContextDraftPath(repoId: string, path: string) {
  return api.post<{ path: string }>(`${endpoint(repoId)}/drafts/validate`, { path, base_revision: null });
}

export function useSaveProjectContextDraft(repoId: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (input: ProjectContextDraftInput) => api.put<ProjectContextDraft>(`${endpoint(repoId)}/drafts`, input),
    onSuccess: (data) => {
      cache.setQueryData<ProjectContextDraft[]>(draftsKey(repoId), (drafts) =>
        [...(drafts ?? []).filter((draft) => draft.path !== data.path), data].sort((a, b) => a.path.localeCompare(b.path)),
      );
      void cache.invalidateQueries({ queryKey: draftsKey(repoId) });
    },
  });
}

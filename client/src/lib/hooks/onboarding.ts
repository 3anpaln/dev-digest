"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OnboardingAttempt, OnboardingPage } from "@/vendor/shared/contracts/knowledge";
import { api, apiFetch } from "../api";

const key = (repoId: string) => ["onboarding-tour", repoId] as const;
const endpoint = (repoId: string) => `/repos/${encodeURIComponent(repoId)}/onboarding`;

export function isActiveAttempt(attempt: OnboardingAttempt | null | undefined) {
  return attempt?.status === "queued" || attempt?.status === "running";
}

export function useOnboardingTour(repoId: string) {
  return useQuery({
    queryKey: key(repoId),
    queryFn: async ({ signal }) => OnboardingPage.parse(await apiFetch(endpoint(repoId), { signal })),
    refetchInterval: ({ state: { data } }) =>
      isActiveAttempt(data?.attempt) || data?.readiness === "publishing" ? 1_500 : false,
  });
}

export function useGenerateOnboarding(repoId: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async () => OnboardingAttempt.parse(await api.post(`${endpoint(repoId)}/generate`)),
    onMutate: () => cache.cancelQueries({ queryKey: key(repoId), exact: true }),
    onSuccess: (attempt) => {
      cache.setQueryData<OnboardingPage>(key(repoId), (current) => current && { ...current, attempt });
    },
    onSettled: () => cache.invalidateQueries({ queryKey: key(repoId), exact: true }),
  });
}

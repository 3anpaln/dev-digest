import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PrBriefResponse } from "@/vendor/shared/contracts/brief";
import { api, apiFetch } from "../api";

export function usePrBrief(prId: string) {
  const queryKey = ["pr-brief", prId] as const;
  const client = useQueryClient();
  const path = `/pulls/${prId}/brief`;
  const read = useQuery({
    queryKey,
    queryFn: async ({ signal }) => PrBriefResponse.parse(await apiFetch<unknown>(path, { signal })),
    refetchInterval: ({ state }) => state.data?.generation.status === "pending" ? 900 : false,
  });
  const generate = useMutation({
    mutationFn: () => api.post<{ accepted: true }>(path),
    onSuccess: () => client.invalidateQueries({ queryKey, exact: true }),
  });
  return { read, generate };
}

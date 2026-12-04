import { z } from 'zod';

const responseLimit = 8 * 1024 * 1024;
const requestTimeout = 10_000;
const id = z.uuid();
const agent = z.object({
  id, name: z.string(), description: z.string(), model: z.string(), enabled: z.boolean(),
});
const repo = z.object({ id, full_name: z.string() });
const finding = z.object({
  id, severity: z.enum(['CRITICAL', 'WARNING', 'SUGGESTION']),
  title: z.string(), file: z.string(), start_line: z.int(), end_line: z.int(),
  rationale: z.string().optional(), suggestion: z.string().nullable().optional(),
  cursor: z.string().optional(),
});
const count = z.int().nonnegative();
const blast = z.object({
  changed_symbols: z.array(z.object({ name: z.string(), file: z.string(), kind: z.string() })),
  downstream: z.array(z.object({
    symbol: z.string(), symbol_file: z.string(),
    callers: z.array(z.object({ name: z.string(), file: z.string(), line: z.int().positive() })),
    endpoints_affected: z.array(z.string()), crons_affected: z.array(z.string()),
  })),
  summary: z.string(),
  counts: z.object({ symbols: count, callers: count, endpoints: count, crons: count }),
  index_status: z.enum(['full', 'partial', 'degraded', 'failed']),
  degraded: z.boolean(),
  reason: z.enum(['flag_off', 'index_failed', 'index_partial', 'repo_too_large', 'no_data']).nullable(),
  indexed_sha: z.string().nullable(),
  pr_files_complete: z.boolean(),
});
const usd = z.number().nonnegative();
const usageStage = z.object({
  model: z.string().max(200).optional(),
  requests: count.optional(),
  outcome: z.enum(['succeeded', 'failed', 'cached']),
  tokens_in: count.optional(),
  tokens_out: count.optional(),
  tokens_partial: z.boolean().optional(),
  costs: z.object({ provider_usd: usd, estimated_usd: usd, unknown_requests: count.optional() }),
  retries: z.object({ structured_output: count, transport: count }).optional(),
  last_attempt: z.enum(['succeeded', 'invalid_output', 'output_limit', 'provider_error', 'transport_error']).optional(),
  usage_id: id.optional(),
});
const usage = z.object({
  partial: z.boolean(), review: usageStage.optional(), intent: usageStage.optional(),
});
const run = z.discriminatedUnion('status', [
  z.object({ run_id: id, status: z.enum(['running', 'failed', 'cancelled']) }),
  z.object({
    run_id: id, status: z.literal('done'),
    verdict: z.enum(['request_changes', 'approve', 'comment']).nullable(),
    usage: usage.optional(),
    counts: z.object({
      critical: z.int().nonnegative(), warning: z.int().nonnegative(), suggestion: z.int().nonnegative(),
    }),
    findings: z.array(finding).max(50), next_cursor: z.string().optional(),
  }),
]);
const convention = z.object({
  id, rule: z.string(), scope: z.string(), decision: z.enum(['accepted', 'rejected', 'pending']),
  evidence: z.array(z.object({
    path: z.string(), start_line: z.int().positive(), end_line: z.int().positive(), url: z.string(),
  })),
});
const conventions = z.object({
  repository: z.string(),
  successful: z.object({ commit: z.string() }).nullable(),
  findings: z.array(convention),
});
const acknowledgment = z.object({
  runs: z.array(z.object({ run_id: id, agent_id: id })).length(1),
});
const errorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

export type ReviewRun = z.infer<typeof run>;
export type RunFinding = z.infer<typeof finding>;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly retryAfter?: number,
  ) {
    super('DevDigest API request failed');
  }
}

export function localOrigin(raw = 'http://127.0.0.1:3001'): string {
  // Validate the literal input before the URL parser can normalize paths or hosts.
  if (!/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?\/?$/i.test(raw)) {
    throw new Error('DEVDIGEST_API_BASE_URL must be a loopback HTTP origin.');
  }
  return new URL(raw).origin;
}

async function responseJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new ApiError(response.status, 'invalid_response');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > responseLimit) throw new ApiError(response.status, 'invalid_response');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function retryDelay(header: string | null): number | undefined {
  if (header === null) return undefined;
  const seconds = /^\d+$/.test(header) ? Number(header) : (Date.parse(header) - Date.now()) / 1000;
  return Number.isFinite(seconds) ? Math.min(300, Math.max(0, Math.ceil(seconds))) : undefined;
}

export function createBackend(origin: string) {
  async function request<T>(
    path: string, schema: z.ZodType<T>, signal: AbortSignal, body?: object,
  ): Promise<T> {
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]);
    let response: Response;
    try {
      response = await fetch(origin + path, {
        signal: requestSignal, redirect: 'manual',
        ...(body && {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        }),
      });
    } catch {
      throw new ApiError(0, 'unreachable');
    }

    if (!response.ok) {
      const body = errorBody.safeParse(await responseJson(response).catch(() => undefined));
      let code = body.success ? body.data.error.code : 'request_failed';
      if (response.status === 404 && body.success && body.data.error.message === 'Agent not found') {
        code = 'agent_not_found';
      }
      throw new ApiError(response.status, code, retryDelay(response.headers.get('retry-after')));
    }

    const parsed = schema.safeParse(await responseJson(response).catch(() => undefined));
    if (!parsed.success) throw new ApiError(response.status, 'invalid_response');
    return parsed.data;
  }

  return {
    agents: (signal: AbortSignal) => request('/agents', z.array(agent), signal),
    repos: (signal: AbortSignal) => request('/repos', z.array(repo), signal),
    pull: (repoId: string, number: number, signal: AbortSignal) =>
      request(`/repos/${encodeURIComponent(repoId)}/pulls/by-number/${number}`, z.object({ id }), signal),
    blast: (prId: string, signal: AbortSignal) =>
      request(`/pulls/${encodeURIComponent(prId)}/blast`, blast, signal),
    start: (prId: string, agentId: string, signal: AbortSignal) =>
      request(`/pulls/${encodeURIComponent(prId)}/review`, acknowledgment, signal, { agentId }),
    findings: (runId: string, filters: URLSearchParams, signal: AbortSignal) =>
      request(`/runs/${encodeURIComponent(runId)}/findings?${filters}`, run, signal),
    conventions: (repoId: string, branch: string, signal: AbortSignal) =>
      request(`/repos/${encodeURIComponent(repoId)}/conventions?${new URLSearchParams({ branch })}`,
        conventions, signal),
  };
}

export type Backend = ReturnType<typeof createBackend>;

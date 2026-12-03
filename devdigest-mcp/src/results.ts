import { createHash } from 'node:crypto';
import type { CallToolResult } from '@modelcontextprotocol/server';

const resultLimit = 16 * 1024;

function result(payload: Record<string, unknown>, structured: boolean, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    ...(structured && { structuredContent: payload }),
    ...(isError && { isError }),
  };
}

export function success(payload: Record<string, unknown>): CallToolResult {
  return result(payload, true);
}

export function failure(
  code: string, message: string, options?: { run_id?: string; retry_after_seconds?: number },
): CallToolResult {
  return result({ code, message, ...options }, code === 'not_implemented', true);
}

type Row = { value: Record<string, unknown>; shortened: string[]; cursor?: string };

export function project(
  value: Record<string, unknown>, limits: Record<string, number>, cursor?: string,
): Row {
  const shortened: string[] = [];
  for (const [key, limit] of Object.entries(limits)) {
    const text = value[key];
    if (typeof text !== 'string' || Buffer.byteLength(text) <= limit) continue;
    const bytes = Buffer.from(text);
    let end = limit;
    while ((bytes[end]! & 0b11000000) === 0b10000000) end--;
    value[key] = bytes.subarray(0, end).toString('utf8');
    shortened.push(key);
  }
  return { value, shortened, cursor };
}

export function pageResult(
  base: Record<string, unknown>, key: string, rows: Row[], finalCursor?: string, runId?: string,
): CallToolResult {
  const items: Record<string, unknown>[] = [];
  const shortened: string[] = [];
  let best: CallToolResult | undefined;
  for (const [index, row] of rows.entries()) {
    items.push(row.value);
    shortened.push(...row.shortened.map(field => `/${key}/${index}/${field}`));
    const next = index + 1 < rows.length ? row.cursor : finalCursor;
    // An intermediate page without a cursor would drop unreturned rows.
    if (index + 1 < rows.length && next === undefined) continue;
    const candidate = success({
      ...base, [key]: [...items],
      ...(next !== undefined && { next_cursor: next }),
      ...(shortened.length && { shortened_fields: [...shortened] }),
    });
    // Reserve enough space for the protocol revision's result envelope.
    if (Buffer.byteLength(JSON.stringify(candidate)) + 64 > resultLimit) break;
    best = candidate;
  }
  if (best) return best;
  if (!rows.length) return success({ ...base, [key]: [] });
  return failure('result_too_large', 'A result exceeds the response limit. Open the item in DevDigest Studio.',
    runId ? { run_id: runId } : undefined);
}

function cursorScope(scope: string[]): string {
  return createHash('sha256').update(JSON.stringify(scope)).digest('base64url');
}

export function localPage<T extends { id: string }>(
  items: T[], limit: number, scope: string[], cursor?: string,
) {
  const tag = cursorScope(scope);
  const encode = (id: string) => Buffer.from(JSON.stringify([tag, id])).toString('base64url');
  let start = 0;
  if (cursor) {
    try {
      const decoded: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      if (!Array.isArray(decoded) || decoded[0] !== tag || typeof decoded[1] !== 'string'
        || encode(decoded[1]) !== cursor) return undefined;
      const index = items.findIndex(item => item.id === decoded[1]);
      if (index < 0) return undefined;
      start = index + 1;
    } catch {
      return undefined;
    }
  }
  const selected = items.slice(start, start + limit);
  const last = selected.at(-1);
  return {
    rows: selected.map(item => ({ item, cursor: encode(item.id) })),
    next: last && start + selected.length < items.length ? encode(last.id) : undefined,
  };
}

import type { JsonSchemaType, Tool } from '@modelcontextprotocol/server';

const str = { type: "string" } as const;
const int = { type: "integer" } as const;
const uuid = { ...str, format: "uuid" };
const cursor = { ...str, minLength: 1, maxLength: 512 };
const repo = {
  ...str, maxLength: 140, pattern: "^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$"
};
const choices = (...values: (string | null)[]) => ({ enum: values });
const array = <T extends JsonSchemaType>(items: T, maxItems: number) => ({ type: "array" as const, items, maxItems });
const object = <T extends Record<string, JsonSchemaType>>(properties: T, optional: string[] = []) => ({
  type: "object" as const, properties, additionalProperties: false,
  required: Object.keys(properties).filter(key => !optional.includes(key))
});
const limit = (value: number) => ({ ...int, minimum: 1, maximum: 50, default: value });
const read = { readOnlyHint: true, openWorldHint: false };
const page = { next_cursor: str, shortened_fields: { type: "array" as const, items: str } };
const pageKeys = Object.keys(page);
const severity = choices("CRITICAL", "WARNING", "SUGGESTION");
const pullNumber = { ...int, minimum: 1, maximum: 2147483647 };

function reviewOutput(detail: boolean) {
  const fields = {
    id: str, severity, title: str, file: str, start_line: int, end_line: int
  };
  const finding = detail
    ? object({ ...fields, rationale: str, suggestion: { type: ["string", "null"] } },
        ["rationale", "suggestion"])
    : object(fields);
  return object({
    run_id: str, status: choices("done", "running", "failed", "cancelled"),
    verdict: choices("request_changes", "approve", "comment", null),
    counts: object({ critical: int, warning: int, suggestion: int }),
    findings: array(finding, 50), usage: { type: "object" }, message: str, ...page
  }, ["verdict", "counts", "findings", "usage", "message", ...pageKeys]);
}

export const tools = [
  {
    name: "list_agents",
    description: "List PR reviewers, models, and IDs.",
    inputSchema: object({ limit: limit(20), cursor }, ["limit", "cursor"]),
    outputSchema: object({
      agents: array(object({ id: str, name: str, description: str, model: str, enabled: { type: "boolean" } }), 50),
      ...page
    }, pageKeys),
    annotations: read
  },
  {
    name: "run_agent_on_pr",
    description: "Review an imported PR and wait for verdict, findings, and usage.",
    inputSchema: object({
      repo,
      pr: pullNumber,
      agent: { ...uuid, description: "ID from list_agents." }
    }),
    outputSchema: reviewOutput(false),
    annotations: {
      readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true
    }
  },
  {
    name: "get_findings",
    description: "Read saved verdict, findings, and usage by run ID.",
    inputSchema: object({ run_id: uuid, severity, limit: limit(10), cursor, finding_id: uuid },
      ["severity", "limit", "cursor", "finding_id"]),
    outputSchema: reviewOutput(true),
    annotations: read
  },
  {
    name: "get_conventions",
    description: "Read accepted repository conventions by branch, path, or topic.",
    inputSchema: object({
      repo, branch: { ...str, minLength: 1, maxLength: 255, default: "main" },
      path: { ...str, minLength: 1, maxLength: 512 },
      query: { ...str, minLength: 1, maxLength: 240 },
      limit: limit(10), cursor
    }, ["branch", "path", "query", "limit", "cursor"]),
    outputSchema: object({
      repo: str, branch: str, scan_commit: { type: ["string", "null"] },
      conventions: array(object({
        rule: str, scope: str,
        references: array(object({ commit: str, path: str, start_line: int, end_line: int }), 2)
      }), 50),
      ...page
    }, pageKeys),
    annotations: read
  },
  {
    name: "get_blast_radius",
    description: "Read PR impact by repo (owner/name) and GitHub PR number. Use next_cursor as cursor to continue.",
    inputSchema: object({ repo, pr: pullNumber, cursor }, ["cursor"]),
    outputSchema: { type: "object" },
    annotations: { ...read, openWorldHint: true },
  }
] as const satisfies readonly Tool[];

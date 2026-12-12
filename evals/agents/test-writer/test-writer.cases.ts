import type { AgentCase } from "../../src/index.js";
import { fixtureReader } from "../../src/artifacts/fixture.js";

const fx = fixtureReader(import.meta.url);

export const cases: AgentCase[] = [
  {
    name: "writes deterministic unit tests for isReviewStale",
    kind: "quality",
    responseOnly: true,
    prompt: `Write Vitest unit tests for \`isReviewStale\` from \`stale-review.ts\`.

Return the test file content in your response. Do not create or modify any files.

\`\`\`ts
${fx("stale-review.ts").trimEnd()}
\`\`\``,
    practices: [
      "Calls vi.useFakeTimers() and vi.setSystemTime(...) to set a fixed clock for the tests.",
      "Restores real timers by calling vi.useRealTimers() in an afterEach block.",
      "Imports and exercises the real isReviewStale function without mocking it.",
      "Begins the test file with a // Covers: comment block describing the behaviors covered.",
      "Asserts that an open review is fresh one millisecond before it reaches seven days old and stale at exactly seven days old.",
    ],
    threshold: 0.75,
    maxTurns: 12,
  },
];

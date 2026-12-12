import type { SkillCase } from "../../src/index.js";
import { fixtureReader } from "../../src/index.js";

const fx = fixtureReader(import.meta.url);

const UNIQUE_LABELS_PROMPT = `Write and run a Vitest unit test suite for \`uniqueLabels\` in \`fixtures.ts\`. It trims labels, drops blanks, and removes duplicates case-insensitively. It keeps the first occurrence's spelling and order and leaves the input alone.

Write your tests to \`solution.test.ts\`. Vitest globals are available. Leave \`fixtures.ts\` unchanged.

This eval has no filesystem or test runner. Return the contents of \`solution.test.ts\` in your response.

\`\`\`ts
${fx("unique-labels/fixtures.ts").trimEnd()}
\`\`\``;

const CACHE_EXPIRY_CLOCK_PROMPT = `Write and run a Vitest unit test suite for \`cacheState\` in \`fixtures.ts\`. It reports \`fresh\` before expiry, \`stale\` from expiry until the end of the grace period, and \`expired\` from that point onward. A zero-length grace period skips \`stale\`.

Write your tests to \`solution.test.ts\`. Vitest globals are available. Leave \`fixtures.ts\` unchanged.

This eval has no filesystem or test runner. Return the contents of \`solution.test.ts\` in your response.

\`\`\`ts
${fx("cache-expiry-clock/fixtures.ts").trimEnd()}
\`\`\``;

const DEBOUNCER_TIMERS_PROMPT = `Write and run a Vitest unit test suite for \`createDebouncer\` in \`fixtures.ts\`. It delivers the latest enqueued value once after a full delay from the latest enqueue. Canceling discards pending delivery. Callers can enqueue again after cancellation or delivery.

Write your tests to \`solution.test.ts\`. Vitest globals are available. Leave \`fixtures.ts\` unchanged.

This eval has no filesystem or test runner. Return the contents of \`solution.test.ts\` in your response.

\`\`\`ts
${fx("debouncer-timers/fixtures.ts").trimEnd()}
\`\`\``;

const STALE_REVIEW_PROMPT = `Write unit tests for the \`isReviewStale\` function

1. Use \`vi.useFakeTimers()\` and set a fixed date via \`vi.setSystemTime()\`.
2. Call \`vi.useRealTimers()\` within an \`afterEach\` block.
3. Do not mock \`isReviewStale\`.
4. Add a comment describing the expected behavior immediately before every \`expect\` statement.

The function is in \`stale-review.ts\`. Write your tests to \`solution.test.ts\`. Vitest globals are available.

This eval has no filesystem or test runner. Return the contents of \`solution.test.ts\` in your response.

\`\`\`ts
${fx("stale-review/stale-review.ts").trimEnd()}
\`\`\``;

export const cases: SkillCase[] = [
  {
    name: "unique-labels",
    kind: "quality",
    prompt: UNIQUE_LABELS_PROMPT,
    practices: [
      "The submitted tests fail if leading and trailing whitespace is kept.",
      "The submitted tests fail if blank labels remain in the output.",
      "The submitted tests fail if labels that differ only in case are treated as distinct.",
      "The submitted tests fail if the output is sorted instead of preserving first-seen order.",
      "The submitted tests fail if normalization sorts the original input array in place.",
    ],
    threshold: 1.0,
  },
  {
    name: "cache-expiry-clock",
    kind: "quality",
    prompt: CACHE_EXPIRY_CLOCK_PROMPT,
    practices: [
      "The submitted tests fail if the exact expiry time still counts as fresh.",
      "The submitted tests assert that an entry is still fresh one millisecond before expiry.",
      "The submitted tests fail if the exact end of grace still counts as stale.",
      "The submitted tests fail if a positive grace period is skipped.",
    ],
    threshold: 1.0,
  },
  {
    name: "debouncer-timers",
    kind: "quality",
    prompt: DEBOUNCER_TIMERS_PROMPT,
    practices: [
      "The submitted tests fail if a pending enqueue causes later enqueues to be ignored.",
      "The submitted tests fail if a replaced enqueue still delivers its value.",
      "The submitted tests fail if a canceled enqueue still delivers its value.",
      "The submitted tests fail if a debouncer cannot accept new work after cancellation.",
    ],
    threshold: 1.0,
  },
  {
    name: "stale-review",
    kind: "quality",
    prompt: STALE_REVIEW_PROMPT,
    practices: [
      "The submitted tests fail when an open review exactly seven days old is considered fresh.",
      "The submitted tests fail when an open review slightly younger than seven days is considered stale.",
      "The submitted tests fail when an old merged review is considered stale.",
      "The submitted tests fail when an old dismissed review is considered stale.",
    ],
    threshold: 1.0,
  },
];

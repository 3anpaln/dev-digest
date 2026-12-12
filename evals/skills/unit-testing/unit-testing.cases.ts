import type { SkillCase } from "../../src/index.js";
import { fixtureReader } from "../../src/artifacts/fixture.js";

const fx = fixtureReader(import.meta.url);

const UNIQUE_LABELS_PROMPT = `Write and run a Vitest unit test suite for \`uniqueLabels\` in \`fixtures.ts\`. It trims labels, drops blanks, and removes duplicates case-insensitively. It keeps the first occurrence's spelling and order and leaves the input alone.

Write your tests to \`solution.test.ts\`. Vitest globals are available. Leave \`fixtures.ts\` unchanged.

This eval has no filesystem or test runner. Return the contents of \`solution.test.ts\` in your response.

\`\`\`ts
${fx("unique-labels/fixtures.ts").trimEnd()}
\`\`\``;

const CACHE_EXPIRY_CLOCK_PROMPT = `Write and run a Vitest unit test suite for \`cacheState\` in \`fixtures.ts\`. It reports \`fresh\` before expiry, \`stale\` from expiry until the end of the grace period, and \`expired\` from that point onward. A zero-length grace period skips \`stale\`.

Cover one millisecond before expiry, the exact expiry time, a time strictly inside a positive grace period, and the exact end of grace. Use explicit times so each assertion can be checked independently.

Write your tests to \`solution.test.ts\`. Vitest globals are available. Leave \`fixtures.ts\` unchanged.

This eval has no filesystem or test runner. Return the contents of \`solution.test.ts\` in your response.

\`\`\`ts
${fx("cache-expiry-clock/fixtures.ts").trimEnd()}
\`\`\``;

const DEBOUNCER_TIMERS_PROMPT = `Write and run a Vitest unit test suite for \`createDebouncer\` in \`fixtures.ts\`. It delivers the latest enqueued value once after a full delay from the latest enqueue. Canceling discards pending delivery. Callers can enqueue again after cancellation or delivery.

For overlapping enqueues, use two different values. Check that nothing is delivered at the first enqueue's deadline, then check that only the second value is delivered at its own deadline. Also cover cancellation and reuse after cancellation.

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
5. Cover open reviews at exactly seven days old and one millisecond younger. Cover both merged and dismissed reviews older than seven days.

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
      "Asserts 'stale' when the fixed clock equals the expiry timestamp and the grace period is positive.",
      "Asserts 'fresh' when the fixed clock is one millisecond before the expiry timestamp.",
      "Asserts 'expired' when the fixed clock equals expiry plus the positive grace period.",
      "Asserts 'stale' at a time strictly after expiry and strictly before the end of grace.",
    ],
    threshold: 1.0,
  },
  {
    name: "debouncer-timers",
    kind: "quality",
    prompt: DEBOUNCER_TIMERS_PROMPT,
    practices: [
      "Enqueues two different values before the first delay ends and asserts that the callback receives the second value at the second enqueue's deadline.",
      "After replacing the first enqueue, advances timers to the first enqueue's deadline and asserts that the callback has not been called.",
      "Cancels a pending value, advances timers beyond its deadline, and asserts that the callback has not been called.",
      "Enqueues a new value after cancellation and asserts it is delivered after the delay.",
    ],
    threshold: 1.0,
  },
  {
    name: "stale-review",
    kind: "quality",
    prompt: STALE_REVIEW_PROMPT,
    practices: [
      "Asserts that isReviewStale returns true for an open review exactly seven days before the fixed clock.",
      "Asserts that isReviewStale returns false for an open review one millisecond younger than seven days.",
      "Asserts that isReviewStale returns false for a merged review older than seven days.",
      "Asserts that isReviewStale returns false for a dismissed review older than seven days.",
    ],
    threshold: 1.0,
  },
];

---
test_file: solution.test.ts
---

Write unit tests for the `isReviewStale` function

1. Use `vi.useFakeTimers()` and set a fixed date via `vi.setSystemTime()`.
2. Call `vi.useRealTimers()` within an `afterEach` block.
3. Do not mock `isReviewStale`.
4. Add a comment describing the expected behavior immediately before every `expect` statement.

The function is in `stale-review.ts`. Write your tests to `solution.test.ts`. Vitest globals are available.

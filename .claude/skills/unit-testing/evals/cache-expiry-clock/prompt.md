---
test_file: solution.test.ts
---

Write and run a Vitest unit test suite for `cacheState` in `fixtures.ts`. It reports `fresh` before expiry, `stale` from expiry until the end of the grace period, and `expired` from that point onward. A zero-length grace period skips `stale`.

Write your tests to `solution.test.ts`. Vitest globals are available. Leave `fixtures.ts` unchanged.

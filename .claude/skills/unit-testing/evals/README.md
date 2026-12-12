# Unit-testing skill evals

These cases measure how the `unit-testing` skill affects the unit tests an agent writes. Give each case to two fresh sessions with the same prompt and fixture. Load the skill in one session. Keep `case.yaml`, grader criteria, and other runs out of both sessions.

| Case | Behavior | Regression checks |
| --- | --- | ---: |
| [unique-labels](unique-labels/prompt.md) | Normalize labels, preserve first-seen order and the input array | 5 |
| [cache-expiry-clock](cache-expiry-clock/prompt.md) | Handle expiry, grace-period boundaries, and zero grace | 3 |
| [debouncer-timers](debouncer-timers/prompt.md) | Deliver the latest value after the delay, cancel, and reuse | 4 |
| [stale-review](stale-review/prompt.md) | Apply the seven-day cutoff to open reviews only | 4 |

## Layout

```text
evals/
  README.md
  harness.mjs
  <case>/
    prompt.md
    case.yaml
    place-files.sh
    files/<fixture>.ts
    graders/NN-<check-id>.md
```

Each `files/` directory contains the comment-free source under test. `place-files.sh` copies it into the destination passed as its first argument, or into the current directory by default. Each grader describes one regression the submitted tests should catch. The shared Node.js harness prepares fixtures and grades tests with the installed Vitest runner.

## Run a case

Use Node.js 22 with `reviewer-core` dependencies installed. Run these commands from the repository root. Repeat with a different run directory for the other condition.

```sh
node .claude/skills/unit-testing/evals/harness.mjs prepare unique-labels .claude/skills/unit-testing-workspace/labels-baseline
```

Give the agent the case's `prompt.md` and prepared fixture. Ask it to write `solution.test.ts` beside the fixture. For the skill-guided condition, also give it [the unit-testing skill](../SKILL.md). To verify the submitted tests on the original fixture, run:

```sh
node reviewer-core/node_modules/vitest/vitest.mjs run --globals --maxWorkers=1 --minWorkers=1 --no-cache .claude/skills/unit-testing-workspace/labels-baseline/solution.test.ts
```

Grade the submission after the agent finishes. The harness reports how many deliberate regressions the suite detected and the scorer's elapsed time in milliseconds. Record agent elapsed time and token usage from the agent run logs separately.

```sh
node .claude/skills/unit-testing/evals/harness.mjs grade unique-labels .claude/skills/unit-testing-workspace/labels-baseline/solution.test.ts
```

## Historical comparison

The original evaluation gave each agent all three fixtures in one session. The baseline needed one revision after Vitest rejected a matcher, and the skill-guided suite passed on its first run. The final suites passed 17 and 13 tests respectively and each caught all 12 deliberate regressions.

The [original report](../../unit-testing-workspace/iteration-1/report.md), token and timing data, and submitted suites are in the local, git-ignored `unit-testing-workspace/iteration-1/` directory. When that archive is present, replay the final suites with:

```sh
node .claude/skills/unit-testing/evals/harness.mjs replay
```

The later [stale-review comparison](../../unit-testing-workspace/stale-review/report.md) ran the new case on its own. Both suites passed all 6 tests on their first run, met all four prompt requirements, and detected all 4 deliberate regressions.

The [GPT-6 medium rerun](../../unit-testing-workspace/gpt6-medium/report.md) covers all four cases, with three fresh sessions per condition. It records first-run pass rates, mutation scores, token use, and elapsed time per session.

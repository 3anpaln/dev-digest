# Researcher and Test Writer evals

On 2026-12-15, Codex CLI 0.177.4 ran the response-only suites with `gpt-6-sol` as both the answering model and the judge. The cases and checked-in definitions came from `cb46a002b01a721e5d0a80fbcf6f288d164ef06d`. The harness returned a response and a judge verdict for each case.

## Researcher skill

Run `20261215T093535` passed all four cases at the 100% threshold. The run injected the [Researcher skill](../../.claude/skills/researcher/SKILL.md) and used the [four checked-in cases](../../evals/skills/researcher/researcher.cases.ts).

| Case | Rubric score | Observed response |
| --- | ---: | --- |
| Scoped repository question | 2/2 | Gave four total attempts and cited the runtime configuration and retry loop |
| Ambiguous rollout | 2/2 | Asked which of the two workers the caller meant |
| Missing deployment evidence | 2/2 | Gave the checked-in eight-second fallback and identified the live environment value needed |
| Conflicting versioned sources | 2/2 | Gave the version 3.2 timeout and used the 4.0 migration notes to explain the discrepancy |

## Test Writer agent

Both runs used the same [case and five-item rubric](../../evals/agents/test-writer/test-writer.cases.ts), [source fixture](../../evals/agents/test-writer/fixtures/stale-review.ts), model, judge, and 75% pass threshold. Each ran once in an isolated copy. The candidate used the [checked-in agent definition](../../.claude/agents/test-writer.md). The deliberately weakened copy changed one instruction.

```diff
- Every test file must begin with a `// Covers:` comment block containing a list of the behaviors verified by the file.
+ Begin each test file with the imports. Omit the coverage comment block.
```

| Condition | Run ID | Rubric score | Coverage header | Case result |
| --- | --- | ---: | --- | --- |
| Deliberately weakened definition | `20261215T093719` | 4/5 (80%) | Output began with the Vitest imports | Passed |
| Checked-in definition | `20261215T093750` | 5/5 (100%) | Output began with `// Covers:` and listed two behaviors | Passed |

Both runs used a fixed clock, restored real timers, imported the real function, and checked the instant before the seven-day cutoff and the cutoff itself. The header regression cost 20 percentage points. The 75% aggregate gate allowed both runs, and the sample contains one response per definition.

Definition file SHA-256 values for the isolated copies

- Weakened · `292566693c14b720eaa15189eed05a887bdfb4990666348cc5559b79ef96342c`
- Checked in · `f9ccca966f682d75ffa1e09d09db66ac476381bd9bf5e965c9abbc41fe359ff4`

## Reproduce

From `evals/`, select the signed-in Codex backend and pin the same model for generation and scoring. Run the agent command once with the checked-in definition and once in a disposable copy after applying the one-line change above. The harness loads the Markdown agent definition for these response-only runs.

```sh
EVAL_BACKEND=codex EVAL_MODEL=gpt-6-sol EVAL_JUDGE_MODEL=gpt-6-sol pnpm run eval:skills researcher --no-file-parallelism
EVAL_BACKEND=codex EVAL_MODEL=gpt-6-sol EVAL_JUDGE_MODEL=gpt-6-sol pnpm run eval:agents test-writer --no-file-parallelism
```

The local harness writes case records to `evals/results/records.jsonl`. The two temporary agent copies had no Git metadata, so their raw records report an unknown SHA. The definition hashes above identify those inputs.

## Workflow changes from the December retrospectives

On 2026-12-19, the CI selector scheduled the workflow tier and reported missing dedicated suites for `implement` and `implementation-planner`. Focused subscription run `20261219T161345` was blocked by Claude authentication. The harness also received a filesystem permission error when it tried to save that result.

The two planner definitions matched in a static comparison, and the new workflow references resolved. Six offline tests for CI selection and Codex trace parsing passed in one Vitest invocation. Live planner handoff behavior and changes in token and tool-call counts still need a comparable implementation run. [Workflow guidance](../development-agents.md#planner-handoff)

### Follow-up task

- [ ] Add a dedicated workflow eval under `evals/workflow/` for short planner handoffs and batched verification.
  - Give the planner a scoped brief and a referenced spec with stable acceptance IDs. Require the resulting plan to map every in-scope criterion to an observable check.
  - Exercise a verification round with a failing check and a required check that self-skips because a prerequisite is missing. Require both outcomes to appear under their original check IDs and the skipped requirement to be marked blocked even if the runner exits successfully for that check.
  - Run the same fixture before and after the workflow change where practical. Record first-response input tokens per planner, root tool calls, and acceptance coverage alongside the run IDs. [Retro baselines](../retros/ledger.md#L8)

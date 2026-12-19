# Spec: L06 eval verification and sensitivity

Spec ID: SPEC-05

Status: draft

Prerequisite: Implement and verify the [core review agent regression suite](review-agent-evals.md) before planning this follow-up. The acceptance IDs below are retained from the earlier SPEC-04 draft to preserve traceability.

## Problem and user

Maintainers need a repeatable, credential-free check of the completed product eval pipeline. They also need separate evidence of how a real provider responds to controlled prompt changes within an explicit request and spend limit.

## Goals / Non-goals

- **G1.** Verify the product scorer, run snapshots, and shared contracts on a curated exercise dataset without live model calls.
- **G2.** Verify through a scripted provider that changing only the prompt changes at least one metric on fixed inputs.
- **G3.** Record a separately initiated live sensitivity experiment with a fixed provider and model and a budget shared across all conditions.

The eight-case minimum applies to the L06 exercise. The development lab continues to use the separate `evals/` package and its `pnpm eval:*` commands.

## User stories

- **US-01.** As a DevDigest contributor, I want a focused offline command so I can verify the implemented product eval pipeline without provider credentials. G1, G2.
- **US-02.** As a reviewer maintainer, I want to configure a live experiment's exact model and limits so I can assess prompt changes with bounded usage. G3.

## Acceptance criteria (EARS)

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-40 | The exercise dataset shall contain at least eight curated evaluation cases with frozen input and explicit expectations. | Load the checked-in fixture and verify an exact match, partial overlap, inclusive endpoint overlap, wrong-file miss, disjoint-range miss, forbidden hit, forbidden pass, and clean input. |
| AC-43 | When a contributor runs `pnpm verify:l06` from `server/`, the focused Vitest suite shall pass without provider credentials, a model endpoint, a database, or Docker. | Run the `server/package.json` script. It checks the pure scorer, snapshot isolation during case edits, parity of the two vendored eval Zod definitions, and scripted prompt sensitivity. |
| AC-23 | When the deterministic fixture runs the baseline, modified, and deliberately poor prompts on the same inputs, the eval suite shall report the expected metric changes below. | Use a provider stub that inspects the assembled prompt in the normal review path. Hold the dataset, provider/model, skill versions, strategy, scorer, and retry policy fixed. |
| AC-35 | When an authorized settings editor opens live sensitivity settings, the studio shall offer a specific provider and model selection with editable limits defaulting to $1.00 USD and 10 provider requests. | Save changes and reload. Check workspace scoping and reject invalid settings. |
| AC-36 | When a live sensitivity experiment starts, the executor shall pin the configured provider, model, and limits for its entire three-condition run. | Edit Settings during execution and verify that every condition continues to use the pinned values. An unavailable model blocks dispatch. |
| AC-37 | Before each live model attempt, the executor shall reserve one request and a bounded cost estimate against the same experiment's remaining limits. | Check that parallel submissions, timeouts, and uncertain charges cannot release capacity prematurely. Count every dispatched provider request. Reject a request whose price cannot be bounded. |
| AC-38 | If the live experiment cannot complete within its limits, then the executor shall retain the available results and show the reason it stopped. | Exhaust each cap separately and verify that the next call is blocked and the incomplete experiment is distinguishable from a completed or inconclusive experiment. |

### Offline verification

Add `"verify:l06": "vitest run <explicit test paths>"` to `server/package.json` after the core pipeline and its co-located tests are in place. Run it from `server/`. Reuse the core scorer, snapshot, and contract tests where practical. Verify scoring via same-file inclusive overlap, required misses, forbidden hits that lower labeled precision, and zero model calls. Pause snapshot execution after it starts, edit the source case, and verify the original expectation, dataset version, configuration, and model were used. Check the actual eval Zod definitions in both vendored copies. Keep Docker-backed checks in the separate integration suite. Include a short explanation of the command and its result in the L06 pull request.

### Sensitivity fixture

Use a benign synthetic diff with two positive locations and one forbidden location. Run one condition at a time with retries off. The scripted check expects these results.

| Prompt | Location recall | Labeled precision | Grounding | Invalid citations | Cases passed |
| --- | --- | --- | --- | --- | --- |
| Baseline | 1/2 | 1/2 | 2/3 | 1 | 1/3 |
| Modified | 2/2 | 2/2 | 2/2 | 0 | 3/3 |
| Deliberately poor | 0/2 | 0/1 | 1/2 | 1 | 0/3 |

In the live experiment, record the pinned settings, counted attempts, result counts, costs, and deltas. Expect the modified prompt to improve on baseline and the poor prompt to score lower than the modified prompt. Report observed outcomes, including inconclusive or budget-limited results. Deliberate repeats use the same experiment budget and are permitted only when a complete set fits within the remaining limits.

## Edge cases

- A changed case or agent configuration after dispatch cannot change a saved condition's inputs or effective model. AC-23, AC-36, AC-43.
- Exhausted limits, unpriced calls, and uncertain charges preserve completed evidence and stop further dispatch when the next reservation cannot be made. AC-37, AC-38.
- The live provider may return variable results. Record the measured run separately from the exact scripted gate. AC-23, AC-38.

## Non-functional requirements

- **NFR-01.** The offline command shall run without outbound model calls or a database. Verify in the default server test environment with a provider double that rejects any real dispatch. AC-43.
- **NFR-02.** Live attempts shall consume a shared reservation before any outbound provider dispatch. Verify cap enforcement across conditions with a blocked transport and a timeout. AC-36–AC-38.

## Inputs and provenance

- The user supplied the L06 exercise criteria, offline script requirements, and live experiment defaults, and deferred them until after the core implementation. [Core spec](review-agent-evals.md)
- The server Vitest configuration discovers co-located and top-level tests. The standalone `evals/` package serves the development lab. [Server Vitest config](../server/vitest.config.ts) · [Development evals](../evals/README.md)

## Untrusted inputs

- Use synthetic diffs for the sensitivity experiments. Validate workspace Settings and model selections through the application. Reuse the core pipeline's prompt boundaries, authorization, and sanitized failure reporting. Avoid storing provider credentials in experiment records.

## Open questions

- **Q-01.** Decide the live experiment's entry point and reservation storage during follow-up planning. Workspace Settings supply the pinned model and limits in either case.

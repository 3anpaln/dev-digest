# Spec: Agent A — Multi-Agent Review

Spec ID: SPEC-07
Status: draft

## Problem and user

PR reviewers can launch individual agents or all agents, but they need to choose the reviewers relevant to a change, see the estimated cost and duration, and follow each agent as it runs. They also need to compare findings at the same code location while retaining the original finding and its author.

## Goals / Non-goals

- **Build in Worktree A.** Add the PR picker, Configure run and results views, historical estimates, parent-run persistence and retrieval, and cross-agent finding groups.
- **Reuse.** Submit the selected agents through `POST /pulls/:id/review`, use the existing executor and per-run SSE and trace, and connect finding actions to their existing owners.
- **Scope exclusions.** Compose Review and publishing, CI and agent-runner engine changes, Developer Zone statistics UI, and new Memory or L06 workflows belong outside Worktree A.

## User stories

- **US-01.** As a PR reviewer, I want to choose agents and see their estimated time and cost so I can decide which reviewers to run.
- **US-02.** As a PR reviewer, I want to follow each agent and reopen the same run so I can use completed results when another agent fails.
- **US-03.** As a PR reviewer, I want to compare findings by location and open each original finding so I can understand where agents agree or disagree.
- **US-04.** As a PR reviewer, I want to inspect a finding and act on it so I can triage it and feed it into Memory or evaluations.
- **US-05.** As a maintainer, I want measured single-agent and three-agent runs so I can understand actual cost and latency.

## Acceptance criteria (EARS)

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-01 | When a reviewer opens **Run Review** on a PR, the PR page shall show a checkbox picker for the agents eligible to review that PR. (US-01) | Open the replacement dropdown, select a subset, and clear the selection. |
| AC-02 | When a reviewer opens **Multi-Agent Review → Configure run**, the studio shall let them choose an accessible PR and then choose agents using checkboxes and **Select all**. (US-01) | Start without a PR, choose one, select all, and switch PRs to check eligibility. |
| AC-03 | While a PR and at least one eligible agent are selected, each picker shall show **Run multi-agent review (N)** using the current selection count. (US-01) | Select one, then three, then clear. Verify that empty selection and pending submission prevent another launch. |
| AC-04 | When a picker loads agents, it shall estimate each agent's duration and USD cost using the median of up to 20 of its most recent successful runs in the last 30 days, scoped to the same workspace, agent, provider, and model. Each metric requires at least three usable observations. (US-01) | Verify the median with outliers, the sample limit and age cutoff, scoping, and independent handling of missing duration and cost. |
| AC-05 | When the selection changes, the picker shall update parallel duration as the maximum selected duration estimate and total cost as the sum of selected cost estimates. If a duration estimate is missing, show **Time estimate unavailable**. If some costs are missing, label the known subtotal **Known cost** and show how many agents it covers. If all costs are missing, show **Cost estimate unavailable**. (US-01) | Exercise complete, partial, and missing histories. Verify that recorded zero costs count as available. |
| AC-06 | When a reviewer submits a valid selection, the review route shall pass exactly those agent IDs to the existing parallel executor. (US-02) | Submit a subset and observe overlapping execution with independent child-run IDs. |
| AC-07 | When a grouped launch succeeds, the review service shall persist one `multi_agent_runs` parent linked to every child from that launch before exposing the group ID. (US-02) | Inspect the DB and response, then submit another launch for the same PR and confirm distinct memberships. Inject a persistence failure and verify atomicity. |
| AC-08 | When the results page opens or reloads by parent ID, the read route shall return that group's children and their available statuses, costs, and findings. (US-02) | Reload during execution and after completion. Verify exact membership even after a newer run starts. |
| AC-09 | While **Columns** is selected, the results page shall show one track per selected agent with its live status, recorded cost when available, findings, and **View trace**. (US-02) | Complete one agent while another is still running, then fail the latter. Verify the successful track and findings stay visible. |
| AC-10 | When a reviewer selects an agent's logs or **View trace** control on the Multi-Agent Review results page (Review Agents), the page shall display the existing PR Agent Run `RunTraceDrawer` sidebar for that agent's child run. The control shall be available in both Columns and Tabs. The sidebar shall reuse **Live log** with `LiveLogStream` and SSE replay, plus the full **Trace** view with configuration, stats, prompt assembly, tool calls, raw output and **Copy raw output** when available. (US-02) | In both modes, click each of two agents' controls and confirm the sidebar opens with the selected agent's identity and distinct run ID, logs and trace. Open during execution, reconnect, then reopen after completion to inspect the saved log, prompt blocks, token counts, per-call costs and grounding rejections. Verify that **Copy raw output** copies the selected agent's output. |
| AC-11 | When persisted findings match on repository-relative file, overlapping inclusive line ranges, and semantic similarity, the multi-run service shall present them as one group with access to every original finding and its producing agent. Each admitted finding must match every existing group member. Reuse the existing matcher and threshold if available. Otherwise, compare titles and descriptions and tune the similarity threshold for precision on labeled examples. (US-03) | Include paraphrases, unrelated findings at the same location, distinct paths, disjoint ranges, and a three-finding chain where only adjacent pairs match. Verify that all source IDs, text and attribution survive. |
| AC-12 | When a group appears in **Where agents disagree**, the results page shall show a verdict for each selected agent, including **did not flag** for a successful agent with no match. (US-03) | Include agents with a match, without a match, running, failed, and cancelled. Verify that incomplete outcomes retain their status. |
| AC-13 | When **Show only conflicts** is enabled, the results page shall show groups with divergent severities or a finding missed by another successfully completed agent. (US-03) | Check equal severities, divergent severities, a completed omission, and an omission inferred solely from a failed run. Basis is the current shared observability contract. |
| AC-14 | While **Tabs** is selected, the results page shall show an agent tab and let reviewers expand that agent's findings to read the original text, confidence, and suggested fix where recorded. (US-03, US-04) | Switch between agents and back to Columns using the same parent ID. Test populated and missing detail fields. |
| AC-15 | When the reviewer uses **Accept** or **Dismiss**, the results page shall apply the existing finding action to the original finding ID. (US-04) | Act on one finding in a multi-finding group and reload. Confirm the action belongs to the selected source finding. |
| AC-16 | When an eligible finding is shown in detail, the results page shall offer **Learn** through Developer Zone Memory and **Turn into eval case** through the L06 preview flow. (US-04) | Open each action and verify the original finding and agent are the source. Verify the existing eval eligibility and explicit save behavior. |
| AC-17 | When the feature is verified on the pinned revision of `3anpaln/dev-digest` PR #24, the verification record shall compare the General Reviewer alone with the General, Performance, and Security reviewers together on the same pinned head SHA. If the reviewer customizes the comparison, record the actual agents and use one of the selected three as the single-agent baseline. (US-05) | Start with one manually launched trial per setup using fixed agent and model settings. If both trials provide usable wall-time and cost data, count them toward the three trials per setup and manually launch the remaining four, alternating which setup runs first across pairs. Record PR/head, agent and run IDs, configuration, cache conditions, wall time, input/output and cached tokens where available, and total recorded USD cost. Report raw trials, medians, and observed ratios for comparable nonzero baselines. |
| AC-18 | When either launch picker initializes its agent selection for a PR, it shall preselect the eligible General, Performance, and Security reviewers and let the reviewer add or remove eligible agents before launch. (US-01, US-05) | Open each picker with all three defaults available, replace one, and verify the estimates, count, and submitted IDs reflect the edited selection. Repeat with one default unavailable. |

## Edge cases

- Show PR and agent loading, empty, and error states. Revalidate the selection when the PR or eligible agents change. Surface a start error with the selection available for retry. (AC-01–06)
- Distinguish recorded zero cost from unavailable telemetry. Treat missing confidence or fix as missing data. (AC-04–05, AC-09, AC-14)
- Preserve completed findings under partial failure. Use persisted child status after stream close or reconnect, including cancellation and traces that arrive after the live log closes. (AC-08–12)
- A successful agent can return zero findings. A failed or cancelled agent supplies a status rather than evidence of an omission. Keep legacy standalone runs readable through the existing PR history. (AC-07–08, AC-12–13)
- Identify every child by its run ID, including when an agent is renamed or removed after launch. Original finding attribution must remain available for downstream Per-Agent Stats. (AC-08, AC-11)

## Non-functional requirements

| ID | Requirement | Verification hint |
| --- | --- | --- |
| NFR-01 | Pickers, mode controls, tabs, finding details and trace links shall be keyboard operable and expose accessible names and state. | Complete the selection and finding inspection flow by keyboard and inspect focus and checked or selected states. |
| NFR-02 | The grouped review shall retain the existing asynchronous launch and failure isolation. | Use delayed agent responses and force one failure while another succeeds. Verify launch returns IDs before completion and each track resolves independently. |
| NFR-03 | Group, estimate, finding, and trace reads shall respect existing workspace and PR access. | Exercise cross-workspace IDs and ineligible agents at the API boundary. |
| NFR-04 | The server review service shall own grouping and estimate policy, with persistence behind its data-access boundary. Any new migration shall append to existing migration history, and changed shared API contracts shall match across client and server. | Inspect dependency direction and migration diff, then run API contract and reload checks. |

## Inputs and provenance

- Six live trials on seeded PR #482 recorded timing and cost on an empty diff. The follow-up on pinned dev-digest PR #24 verified four changed files in every run. [Live comparison](../docs/experiments/spec-07-multi-agent-comparison.md#follow-up-on-dev-digest-pr-24)
- User brief and five attached designs establish the PR dropdown, empty and populated Configure run screens, Columns, and Tabs + Detail. Example agents, counts, dollar amounts and findings illustrate layout.
- Baseline `caf665a` establishes independent child runs, persisted terminal status, SSE replay and trace lookup. [Server review contract](../server/specs/review-runs.md) · [Review routes](../server/src/modules/reviews/routes.ts)
- The parent table has workspace, PR, and timestamp columns. Child membership requires a persisted association. The vendored observability contract is a starting point for the read shape and conflict semantics. Its placeholder route comments need reconciliation with the required existing launch route. [Run schema](../server/src/db/schema/runs.ts) · [Server observability contract](../server/src/vendor/shared/contracts/observability.ts) · [Client observability contract](../client/src/vendor/shared/contracts/observability.ts)
- Existing trace, finding action, and eval interfaces supply the integration boundaries. [PR detail](../client/specs/pr-detail.md) · [Eval pipeline](eval-pipeline.md) · [Eval eligibility and preview](review-agent-evals.md)

## Untrusted inputs

- Validate route IDs and selected agent IDs at the server boundary, require a nonempty unique eligible set, and scope PR, children, history and trace access to the caller's workspace.
- Treat repository paths, diffs, findings, prompt blocks and log events as untrusted content. Render these through existing display primitives and use the original finding ID for authorized mutations.

## Open questions

None identified. The approved decisions for Q-01, Q-02, and Q-03 are captured in AC-17–18, AC-04–05, and AC-11 respectively. Matcher discovery and any required threshold tuning are implementation tasks under AC-11.

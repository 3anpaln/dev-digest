# Spec: Agent Performance

Spec ID: SPEC-09
Status: draft

## Problem and user

Studio users who operate several review agents need to compare usage, cost, duration, and reviewer decisions across their workspace. Inspecting agents one at a time makes it hard to reconcile total spend or judge whether a high accept rate comes from meaningful review activity. The dashboard gives them a common period, comparable metrics, and a path to the individual agent.

## Goals / Non-goals

- Give workspace members one view of recorded run activity and cost across repositories and agents for a selected period.
- Make accept rates comparable across the workspace summary and agent rows through shared decision rules and visible denominators at both levels.
- Show how stored costs are distributed across agents and models, with enough context to interpret missing telemetry.
- Keep the dashboard read-only. Run execution, CI refresh, and finding triage retain their existing workflows.
- Ship the dashboard first. The future per-agent Stats tab can reuse the same read-only aggregation and is outside this release.
- Scope the initial design to the four summary metrics, agent table, and paired cost breakdowns. The mockup's prior-period cost delta, table trend arrows, and decorative sparkline and gauge are optional design treatments outside the acceptance criteria.

## User stories

- **US-01.** As a workspace member, I want to choose a period and see agent activity across repositories so I can assess usage and compare individual agents.
- **US-02.** As a PR reviewer, I want to see how many decisions support each accept rate so I can interpret and sort comparisons responsibly.
- **US-03.** As a workspace maintainer, I want to see the saved cost and duration of agent runs and where the cost is concentrated so I can understand usage without generating a new run.
- **US-04.** As a workspace member, I want useful feedback while data loads, when a period is empty, and when a read fails so I know whether to wait, change dates, or retry.

## Acceptance criteria (EARS)

The table uses the shared metric rules below.

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-01 | The Studio shall expose **Agent Performance** in the **Global** sidebar and open it in the shared Studio shell. (US-01) | Navigate to the screen from Global, reload it directly, and check the active link. Repeat without an active repository. |
| AC-02 | When the user selects **1 day** or **30 days**, Agent Performance shall apply the corresponding rolling window to all summaries, rows, and breakdowns. The initial period shall be **30 days**. (US-01, US-03) | Freeze the clock and seed runs inside, outside, and exactly on each boundary. Verify the initial period and switch presets. |
| AC-03 | When the user applies a valid custom start and end date, Agent Performance shall apply that calendar date range, inclusive of both dates in the displayed time zone. (US-01, US-03) | Apply a single-day range and a range across a daylight-saving transition. Check midnight boundaries and consistency across the screen. |
| AC-04 | If the custom range is incomplete, invalid, or reversed, then Agent Performance shall identify the invalid input and keep the last applied range. (US-04) | Try missing, malformed, and reversed dates. Verify the error and that an invalid request is never sent. |
| AC-05 | When a period is loaded, Agent Performance shall display **Total runs** as the number of distinct stored agent runs in the period. (US-01) | Seed child runs from one grouped launch, a standalone run, an imported CI run, and one run with several findings. Count each eligible run once. |
| AC-06 | When a period is loaded, Agent Performance shall display **Total cost** in USD with a clear indication of incomplete cost coverage. (US-03) | Compare mixed recorded, zero, and missing costs. Reconcile the known subtotal with both breakdowns before rounding. |
| AC-07 | When a period is loaded, Agent Performance shall display **Avg. accept rate** as the pooled finding accept rate with the total decision count. (US-02) | Give one agent 1 accepted out of 1 decision and another 3 out of 9. Expect 40% and 10 decisions. Add pending findings and verify that the percentage and denominator stay the same. |
| AC-08 | When the period contains a run attributable to an agent, Agent Performance shall identify the **Most-active agent** by run count and show that agent's period run count, accept rate, and decision denominator. The card shall use the row's display for an unavailable rate or a small sample. (US-01, US-02) | Compare agents with different counts and decision totals. Verify the winning agent's own rate and denominator, then exercise a tie, a winner with zero decisions, and the case where every run lacks agent identity. |
| AC-09 | When the period contains runs, Agent Performance shall show an agent table with **Agent**, **Runs**, **Avg. cost**, **Avg. duration**, **Accept rate**, **Last run**, and **View**. Each rate shall show its finding-decision denominator alongside the percentage or unavailable value. (US-01, US-02, US-03) | Seed two agents, one with decisions and one with pending findings only. Inspect the complete row values, including the scoped last-run timestamp and decision counts. |
| AC-10 | When the user sorts by **Accept rate**, Agent Performance shall rank rows with at least 10 decisions by the unrounded rate in the requested direction and place rows with fewer decisions after the ranked rows. An observed rate from fewer than 10 decisions shall carry a visible **Small sample** label. (US-02) | Use rows with 0, 1, 9, and 10 decisions, including a one-decision 100% row. Verify both sort directions and tie handling. |
| AC-11 | When the user selects **View** on a row linked to an accessible agent, Agent Performance shall open the existing agent detail page at `/agents/:id`. (US-01) | Use two similarly named agents and verify that the link opens the existing detail page for the selected agent ID. |
| AC-12 | When recorded costs exist for a period, Agent Performance shall show **Cost by agent** and **Cost by model**, each with the group and USD amount available as text. (US-03) | Change an agent's model between runs and verify both models appear independently. Check a known charge with a missing model, zero cost, and partial coverage. |
| AC-13 | While the selected period is loading, Agent Performance shall show a loading state associated with that period. (US-04) | Delay initial and range-change responses. Switch quickly between periods and verify an older response cannot replace the current result. |
| AC-14 | When a read succeeds with no eligible runs, Agent Performance shall show a period-specific empty state with **Total runs** equal to zero and keep the range control available. (US-04) | Open an empty workspace and an empty period in a populated workspace, then switch to a populated period. |
| AC-15 | If the read for the selected period fails, then Agent Performance shall show a recoverable error with **Retry** for that period. (US-04) | Fail the read, check the selected period is retained, then retry against a successful response. |
| AC-16 | The workspace performance read at `GET /agents/performance` shall use shared, read-only server aggregation over stored runs, run telemetry, and findings. The aggregation shall support workspace and single-agent scopes so a future per-agent Stats read can use the same metric rules. (US-01, US-02, US-03) | On the same stored fixture and period, compare an agent's dashboard row with the aggregation result scoped to that agent. Verify run count, cost, duration, and finding-decision metrics. |
| AC-17 | When users open, filter, sort, or retry Agent Performance, the Studio and API shall serve the dashboard without launching a run, making a model call, refreshing CI, or changing stored run or finding data. (US-03, US-04) | Fail model, run-launch, and external refresh stubs on invocation. Exercise all dashboard interactions and compare stored run and finding state before and after. |

### Shared metric rules

| Metric | Rule |
| --- | --- |
| Period (AC-02–04) | Use the stored run timestamp `agent_runs.ran_at`. Presets are rolling 24-hour and 30 × 24-hour windows ending at the request time. Custom dates use the Studio user's local time zone, displayed alongside the selection. Both modes use an inclusive start and exclusive end. For custom dates, the exclusive end is the next local midnight. |
| Run scope (AC-05, AC-08–09) | Count one row per accessible `agent_runs.id` within the interval, across repositories, stored statuses, standalone and grouped child runs, and imported CI runs. A parent launch record adds no runs. Include disabled agents and allow current agents with zero runs in the populated table. |
| Agent identity and last run (AC-08–11) | Group by stored agent ID, using launch identity as a fallback for deleted agents when available. Use the current name for an existing agent and the saved launch name for a historical agent when available. Display remaining runs under **Unknown agent**. **Last run** is the latest eligible run timestamp for that row. Default order is run count descending, then agent name and stable ID ascending. Use that order to break equal accept rates and ties for most active. Exclude the unknown group from the most-active selection. |
| Per-agent accept rate (AC-07, AC-09–10) | Count each saved finding linked to a selected run through its review once. The effective decision is the currently saved accepted or dismissed state. Pending findings contribute zero decisions. Divide accepted by accepted plus dismissed. Display an unavailable rate and **0 decisions** when the denominator is zero. A zero accept rate represents decisions with no accepts. The run timestamp determines eligibility, so a later decision on a finding from that run can change its period's rate. |
| Workspace accept rate (AC-07) | Divide total accepted findings by total decided findings across eligible runs. The pool includes even small samples and uses the same zero-decision display as a row. |
| Cost and duration (AC-06, AC-09, AC-12) | For local runs, use the saved review-attempt cost with the existing `loggedCost` rules, including attempt deduplication and unavailable telemetry. For imported CI runs, use the linked saved CI cost once. Total cost is the sum of known run costs. Average cost and duration are arithmetic means over runs with usable values for the respective metric. A recorded zero is usable. When coverage is partial, identify the known cost subtotal and show its priced run count against the total. When no value supports an average or all run costs are unavailable, show an unavailable value. |
| Breakdown (AC-12) | Group known run costs by agent and by the provider and model recorded on the run. Preserve known cost with no stored model under **Unknown model**. Each breakdown reconciles to the known total at source precision. Follow the paired chart and textual legend layout in the screenshot when sums are positive. If all recorded costs are zero, show the recorded amounts in text. If no costs are recorded for existing runs, show a cost-specific empty message. |

## Edge cases

- A deleted agent can contribute to period totals. Show a historical or unknown identity as available, and omit **View** where there is no accessible target. Runs without agent identity still count and contribute usable stored measurements. (AC-05, AC-09, AC-11–12)
- A finished run can have unknown cost, and an in-progress run may have neither duration nor cost yet. A failed or cancelled run can have stored costs. Imported CI runs without saved findings do not turn reported finding counts into decisions. (AC-05–07, AC-09, AC-12)
- A zero-run agent has unavailable averages, accept rate, and last-run value. If the period has runs but none with identified agents, the most-active card shows an unavailable value. (AC-08–10)
- Changes to draft dates and cancellation of the custom picker leave the applied period in place. Results from a previous period stay out of the current period's metrics during loading or errors. (AC-03–04, AC-13–15)

## Non-functional requirements

| ID | Requirement | Verification hint |
| --- | --- | --- |
| NFR-01 | The Studio shall expose keyboard-operable date, sort, retry, and View controls with accessible names, visible focus, and accessible sort and loading state. The cost legends and sample labels shall convey their values without relying on color. | Complete the flow by keyboard. Inspect table headers, the active sort direction, status feedback, and text equivalents for the chart and sample states. |
| NFR-02 | The API shall limit aggregation to runs readable by the authenticated workspace member and enforce workspace consistency for related agents, reviews, findings and source data. | Inject a second workspace's run, review, and trace, including a run that links across workspaces, and check that none contributes to any aggregate. |
| NFR-03 | The dashboard shall read a bounded set of workspace aggregate responses per applied period. The number of browser reads shall stay independent of the number of runs, agents, and findings. | Compare browser request counts for small and large fixtures and inspect the payload for aggregate results without raw findings or traces. |
| NFR-04 | The server's statistics use case shall own selection and metric semantics. Routes adapt and validate request context, persistence adapters perform scoped reads, and Studio renders aggregate results. Changed shared shapes shall agree across both vendored copies. | Inspect dependencies for inward direction, compare the two contracts, and exercise the API shape with a client fixture. |
| NFR-05 | The API shall produce summaries, table metrics, and breakdowns from one coherent read of the selected period. | Commit a run or finding decision during an aggregate read. Verify each result reconciles internally and a subsequent read reflects the updated data. |

## Inputs and provenance

- The user approved dashboard-first delivery, **View** opening the existing agent detail page, and shared read-only aggregation for future per-agent Stats reuse. (AC-11, AC-16)
- The user brief establishes the global link, date modes, KPIs, table fields, breakdowns, period run count, accept-rate denominator, low-sample handling, read-only behavior, and per-agent Stats reuse. The attached design depicts the four cards, sortable table, and paired donut charts with legends. Its sample numbers and trend values illustrate layout.
- Baseline `9ec6d37` has the Global navigation group, the `/agent-performance` shell matcher, and English message placeholders for the dashboard. The navigation definitions contain no Agent Performance link and the route has no page implementation. [Sidebar navigation](../client/src/vendor/ui/nav.ts) · [Shell matcher](../client/src/components/app-shell/helpers.ts) · [Messages](../client/messages/en/agentPerformance.json)
- The attached brief refers to an existing per-agent Stats tab. The baseline agent editor exposes Config, Skills, Context, Evals, and CI, and the registered agent module has no Stats or Performance read. The vendored contracts describe `GET /agents/:id/stats` and `GET /agents/performance` as candidate interfaces. They establish nullable metrics and acted-finding acceptance semantics but leave range parameters and cost coverage unspecified. [Agent tabs](../client/src/app/agents/%5Bid%5D/_components/AgentEditor/constants.ts) · [Agent routes](../server/src/modules/agents/routes.ts) · [Server Stats contract](../server/src/vendor/shared/contracts/observability.ts#L89) · [Client Stats contract](../client/src/vendor/shared/contracts/observability.ts#L89) · [Server Performance contract](../server/src/vendor/shared/contracts/productionize.ts#L136) · [Client Performance contract](../client/src/vendor/shared/contracts/productionize.ts#L136)
- Existing persisted run and review data can support the draft rules. Review run history establishes workspace scoping and the stored cost calculation. Skill Stats provides precedent for current accepted and dismissed counts on findings linked to eligible runs and has its own skill-specific selection. CI import establishes a separate persisted cost and run source. [Run storage](../server/src/db/schema/runs.ts) · [Review and findings storage](../server/src/db/schema/reviews.ts) · [Run reads](../server/src/modules/reviews/repository/run.repo.ts) · [Saved cost](../server/src/modules/pulls/latest-run.ts) · [Skill Stats repository](../server/src/modules/skills/repository.ts#L180) · [CI import](../server/src/modules/ci/routes.ts#L131)
- Existing verification references include agent navigation, stored run costs, and workspace isolation. [Agent browser flow](../e2e/specs/03-agents.flow.json) · [Review integration suite](../server/test/reviews.it.test.ts) · [CI check map](../TESTING.md)

## Untrusted inputs

- Validate date mode, custom dates, the time zone or resolved timestamp bounds, and any agent ID from a route or query at the API boundary. Reject invalid or reversed ranges and derive workspace and membership from authenticated request context.
- Treat stored names, model labels, CI metadata and traces as untrusted. Render labels as text. Use only validated stored costs and telemetry for aggregation. Return aggregate fields without exposing raw findings, trace text, prompts, or credentials.

## Open questions

None identified. Q-01 was resolved by the dashboard-first decision in AC-11 and AC-16.

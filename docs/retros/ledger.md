# Workflow retrospectives

## Multi-Agent Review and Export to CI

Both features started after the runner reached main. Commit [9cf0c41](https://github.com/3anpaln/dev-digest/commit/9cf0c41) added the standalone runner. [PR #34](https://github.com/3anpaln/dev-digest/pull/34) brought it into main before [Multi-Agent Review #35](https://github.com/3anpaln/dev-digest/pull/35) and [Export to CI #36](https://github.com/3anpaln/dev-digest/pull/36). PR #34 also included Lab 07 work.

| Execution mode | Elapsed for both features | Basis |
| --- | ---: | --- |
| Sequential projection | 2 h 13 m 49 s | Sum of the two recorded windows (15 m 57 s and 1 h 57 m 52 s), assuming identical work and no gap. |
| Parallel projection | 1 h 57 m 52 s | Longer of the two windows, assuming both start together and their durations stay constant. |
| Actual parallel execution | Unknown | The retros use different observation windows and the CI record has incomplete coverage. The ledger has no shared start-to-verification measurement. |

The projections imply a difference of about 16 minutes under those assumptions. For a measured comparison, record a paired sequential and parallel run from the same runner baseline with the same acceptance checks. Capture one wall-clock window for each pair from the first implementation start through integrated verification.

## Individual runs

| Run date | Workflow | Run key | Mode | Coverage | Input tokens | Cached input | Output tokens | Total tokens | Tool calls | Elapsed ms | Peak subagents | Next action |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 2026-12-06 | SPEC-01 Project Context implementation | c70aa4128afa5cff | deep | Observed subtotal, 9 agents with usage, one subagent turn missing usage | 96388572 | 93232896 | 232560 | 96621132 | 507 | 47392010 | 4 | Give review agents a focused handoff. Compare first-response input tokens and preserve acceptance and review coverage. |
| 2026-12-11 | Unit-testing skill evaluation | 5bb3a34b6b15a31b | deep | All three agents have observed usage and completed turns | 1028827 | 972800 | 14650 | 1043477 | 31 | 249179 | 2 | Repeat both conditions and track first-run failures, elapsed time, and regression detection. |
| 2026-12-12 | Unit-testing skill GPT-6 medium rerun | 0470d785ea7c4a00 | deep | 24 completed authoring turns. Coordinator and grader usage excluded. | 3293932 | 3178240 | 39196 | 3333128 | 153 | 480511 | 3 | Track supported matcher use in future runs alongside first-run pass rate and mutation score. |
| 2026-12-14 | Eval pipeline demo | dfceda2a79c11eae | deep | Observed, 2 threads with usage. Demo window only. | 16693880 | 16459648 | 25606 | 16719486 | 160 | 984168 | 1 | Batch related verification calls. Compare root tool calls and active time with the same acceptance flow. |
| 2026-12-15 | Eval pipeline seeded dashboard and follow-up | 4ed36515d4ba1e03 | deep | Observed, 2 threads with usage. Seeded dashboard and follow-up window. | 29261111 | 28668455 | 70967 | 29332078 | 148 | 6446233 | 1 | Record runnable browser and PostgreSQL checks at handoff. Track root active time, tool calls, and check outcomes. |
| 2026-12-15 | L06 bonus tasks specification and planning | 05f362819880b1f8 | deep | Observed, 5 threads with usage. Specification and planning window. | 7899709 | 7618760 | 28690 | 7928399 | 64 | 5602380 | 3 | Pass the approved spec and a bounded brief to each planner. Compare first-response input and acceptance coverage. |
| 2026-12-15 | L06 bonus tasks implementation and verification | 16ad7e33f5d1e356 | deep | Observed, 4 threads with usage. Standalone trials and later hook sessions outside window. | 20376804 | 19778510 | 74457 | 20451261 | 160 | 9840305 | 2 | Check native host dispatch early. Track pass, failed-check denial, and destination ref evidence against AC-14 through AC-16. |
| 2026-12-19 | SPEC-07 Multi-Agent Review implementation | eaf8f345cf2aeb46 | deep | Observed usage and completed turns for root and three subagents. Implementation turn only. | 26192802 | 25897520 | 55831 | 26248633 | 260 | 957346 | 2 | Confirm executor behavior and test access before implementation. Batch final suite runs and track root tool calls, first-pass results, and acceptance coverage. |
| 2026-12-19 | SPEC-07 CI implementation attempt | 2026-12-19-spec-07-ci-implementation-attempt | quick | Conversation only. One root turn, no descendant turns, no usage telemetry. | unknown | unknown | unknown | unknown | unknown | unknown | 0 | Confirm a writable Actions fixture and required-check permissions before implementation approval. Track time to first live job and verify the installed bundle from a clean repository. |
| 2026-12-19 | SPEC-07 CI implementation | 90bf9ec6dd588bdc | deep | Partial: root has one incomplete turn; root active time unknown. | 37518794 | 37007951 | 159273 | 37678067 | 273 | 7072000 | 2 | Give reviewers the approved plan and check evidence in a bounded handoff; the first root response used 216,701 input tokens and the verifier initially lacked the plan. Track first-response input and live PR execution next time. |
| 2026-12-26 | SPEC-09 Agent Performance specification through verification | 92eddf41ca031852 | deep | Partial, 4 threads. One spec turn lacks usage. One descendant role unknown. Root active 32m 44s. | 33380739 | 32628204 | 78885 | 33459624 | 221 | 8006650 | 1 | Preflight browser isolation and cold route readiness on Windows. Track retries, time to first passing browser suite, and the same acceptance coverage. |

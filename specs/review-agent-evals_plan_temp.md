# Development Plan · Review agent regression suite

Implement the core [SPEC-04](review-agent-evals.md) workflow. Reviewers can preview and save expectations, run a reviewer against a frozen dataset, and compare saved configurations and results in Studio.

The [L06 exercise and sensitivity verification](l06-eval-verification.md) follow core implementation and verification.

## 1. Build the scorer and settle the contracts

- Start with the pure scorer and co-located Vitest tests. Match exact file paths and overlapping inclusive line ranges. Apply forbidden expectations first, then use deterministic one-to-one matching for positive expectations. Count unmatched positive expectations as misses and other unmatched surfaced findings as unjudged. Persist numerator and denominator counts and handle empty denominators. Collect grounding counts at the shared citation gate before scope filtering.
- Extend the existing `eval_cases` schema and add an `eval_dataset_runs` header and `eval_run_results` records for distinct frozen inputs and case outcomes. Preserve the existing per-case `eval_runs` records and make unverifiable legacy cases ineligible for new runs. Add a migration and append its journal entry. Keep historical snapshots independent of mutable cases, agents, skills, and source PRs.
- Define the case, preview, run, history, and result schemas in both vendored Zod copies. Verify parity of the actual eval definitions and any referenced eval base schemas. Settle these contracts and share fixtures before parallel server and Studio work.

[Eval schema](../server/src/db/schema/eval.ts) · [Server contracts](../server/src/vendor/shared/contracts/eval-ci.ts) · [Client contracts](../client/src/vendor/shared/contracts/eval-ci.ts) · [Implementation skill map](../.claude/skills/implement/SKILL.md)

## 2. Capture review inputs and manage cases

- Capture the exact reviewed diff, PR metadata, and available intent and context at the normal review engine boundary. Record missing inputs. Handle oversized or failed capture independently so the completed PR review remains readable. Explain unavailable replay evidence when a reviewer tries to convert a finding.
- Resolve the finding, disposition, destination, and workspace on the server. Show an unsaved preview and require an explicit save. Accepted findings become active `must_find` cases. Dismissed findings become draft `must_not_flag` cases and join the current dataset after confirmation. Recheck source disposition and destination at save. Use idempotent conversion and revision-checked edits.
- Support skill-owned cases from findings whose source run recorded the skill, plus manual skill cases from a bounded unified diff and an explicit expectation. Allow manual creation before a reviewer is linked. Require an eligible linked reviewer to execute a skill dataset. Keep cases and histories workspace-scoped for shared catalog skills.

[Review executor](../server/src/modules/reviews/run-executor.ts) · [Server guide](../server/AGENTS.md)

## 3. Plan and execute paid requests

- Implement a run preview and `POST /agents/:id/eval-runs`. Resolve one shared plan for preview and dispatch, including deduplicated inputs, chunks, token bounds, request count, maximum attempts, and estimated cost when available. Use one request per distinct input when the selected strategy and input size allow it.
- Default new runs to the lowest estimated cost among eligible workspace models. Offer the saved agent model explicitly. Baseline replay pins the earlier dataset and preselects its effective provider and model if available. Show effective configuration differences before submission and require an explicit replacement if the original model cannot run.
- Validate scope, dataset eligibility, model selection, skill link, and the accepted request plan before queueing. In one transaction persist the immutable dataset, model, prompt, skill versions, execution plan, scorer version, and retry policy. Return `202` with a durable run ID. Use idempotent start requests and managed execution with conditional claims.
- Enforce the confirmed attempt cap at the provider dispatch boundary. The default allows zero SDK, transport, schema-repair, or job retries. An explicit per-run toggle permits one additional attempt per failed planned request across repair and transport. Persist completed results and known charges after a failure. Reconcile an interrupted run without repeating requests whose outcome is uncertain.
- Validate the proposed operational defaults against representative fixtures. Start with 100 cases, 20 distinct inputs, 512 KiB per input, 4 MiB per snapshot, one active run per workspace, five minutes of queue time, and a 15-minute run deadline.

[Managed jobs](../server/src/platform/jobs.ts) · [Review engine](../reviewer-core/src/review/run.ts) · [Engine guide](../reviewer-core/AGENTS.md)

## 4. Connect the Studio views

- Wire the finding action and preview to both uses of FindingCard. Add the shared Evals surface to Agent Editor and Skill Editor with case editing, confirmation, run controls, metrics, and history. The skill surface also provides manual case creation and an eligible reviewer selector.
- Add Eval Dashboard to the Skills Lab sidebar. Show recent run status, dataset owner, execution agent, and links to saved details. Poll active runs with workspace-scoped cache keys so status stays discoverable after reload.
- Compare two completed runs for the same dataset owner. Show effective configuration, dataset and scorer versions, metric and cost deltas, prompt diff, and skill changes. Flag incompatible versions and offer baseline replay. Show an expectation beside the actual matched finding and describe recall as location recall in metric help.

[Client guide](../client/AGENTS.md) · [Browser guide](../e2e/AGENTS.md)

## 5. Verify the integrated core

| Check | Evidence |
| --- | --- |
| Scoring and contracts | Pure scoring and grounding tests plus parity of the two eval Zod definitions. Cover same-file overlap, boundary cases, forbidden hits, duplicate candidates, and zero denominators. AC-15–16, AC-41–42. |
| Cases and source capture | Verify preview, cancellation, edit, draft confirmation, manual skill cases, authorization, and successful ordinary reviews after capture failure. AC-01–07, AC-24, AC-39, AC-44, AC-48, NFR-02. |
| Runs and provider attempts | Pause execution, edit the source case, and assert that the run uses the original dataset and configuration. Test baseline selection, preview-to-dispatch agreement, provider request counts, unknown costs, idempotency, skill eligibility, and isolation from normal review writes. AC-08–14, AC-17, AC-25–26, AC-29–34, AC-45–47, NFR-02–05. |
| PostgreSQL release check | Apply fresh and upgrade migrations. Verify real API persistence, legacy reads, snapshot isolation, conditional claims, restart recovery, and terminal results. A Docker skip leaves this release check pending. NFR-02, NFR-03, NFR-05. |
| Studio and seeded browser flow | Verify accessible case actions, run status after reload, both editor tabs, dashboard navigation, comparisons, and per-case evidence. Use seeded data or injected provider responses without real provider credentials. AC-18–22, AC-27–28, AC-49–50, NFR-01. |

Run `npm run build` and `npm test` from `reviewer-core/`. From `server/`, run `pnpm typecheck`, `pnpm exec vitest run --exclude '**/*.it.test.ts'`, and `pnpm exec vitest run .it.test`. From `client/`, run `pnpm typecheck`, `pnpm test`, and `pnpm build`. Run `bash scripts/e2e.sh` from the repository root. Use Node.js 22 and pnpm 10 for the server and client.

## Execution recommendation

Settle the shared contracts and fixtures first. Then split the backend and engine work from the Studio work, with the orchestrator owning contract parity, the seeded browser flow, and integrated verification.

[Testing guide](../TESTING.md) · [Development workflow](../docs/development-agents.md)

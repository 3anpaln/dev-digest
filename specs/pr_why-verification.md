# SPEC-03 PR Brief verification report

**2026-12-07 · Verdict.** The dedicated Plan Verifier found two unmet criteria at `fdeceac`. The follow-up Studio changes resolve AC-17 and AC-18. All 79 Studio tests, the TypeScript check, and the production build passed with those changes applied. This report covers the implementation commit and the two follow-up fixes in the working tree. [Specification](pr_why.md) · [Development plan](../pr-why-plan_temporary.md) · [Submission PR #30](https://github.com/3anpaln/dev-digest/pull/30)

## Findings and resolution

| Criterion | Finding at `fdeceac` | Follow-up evidence |
| --- | --- | --- |
| AC-17 · Outdated brief | Refresh progress hid the outdated notice while the previous brief remained visible. The issue also occurred when Overview reloaded during a pending refresh. | **Verified.** Studio shows revision freshness alongside progress. The regression test reloads with a stale brief and an active attempt, verifies that review focus is unavailable and no new generation starts, then checks that the current result clears both notices and restores navigation. [Card](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/OverviewTab/PrBriefCard.tsx#L57) · [Reload regression](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/OverviewTab/PrBriefCard.test.tsx#L122) |
| AC-18 · Diff line reveal | Studio counted Git’s `\ No newline at end of file` marker as a source line. A valid server anchor could focus the marker while the replacement appeared one line later. | **Verified.** Studio renders the marker without advancing either line counter. Regression tests verify focus on the added source line in Smart and Original order. The earlier browser run verified viewport scrolling for an ordinary target and file-level fallback. [Studio parser](../client/src/components/diff-viewer/helpers.ts#L31) · [Focus regressions](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/OverviewTab/PrBriefCard.test.tsx#L145) · [Browser flow](../e2e/specs/13-pr-brief.flow.json#L84) |

## Acceptance criteria

| Criterion | Status | Evidence |
| --- | --- | --- |
| AC-01 | Verified | Overview renders one brief with the PR description alongside it. Agent runs retains its Intent card. [Overview composition and test](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/page.test.tsx#L89) |
| AC-02 | Verified | Missing or legacy cache permits explicit generation, and a failed read can be retried. The initial read dispatches no model request. [Studio test](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/OverviewTab/PrBriefCard.test.tsx#L72) · [API test](../server/test/pr-brief.it.test.ts#L109) |
| AC-03 | Verified | Studio announces generation and disables repeat activation while pending. [Card](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/OverviewTab/PrBriefCard.tsx#L48) |
| AC-04 | Verified | The brief displays the generated summary. Prompt instructions cover unknown motivation when evidence is sparse. [Card](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/OverviewTab/PrBriefCard.tsx#L101) · [Prompt](../server/src/modules/brief/prompt.ts#L8) |
| AC-05 | Verified | Risk titles and grounded references render, with revision links where available and empty copy for an empty list. [Risk rendering](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/OverviewTab/PrBriefCard.tsx#L103) · [Grounding test](../server/test/pr-brief.test.ts#L103) |
| AC-06 | Verified | Review focus preserves validated order and shows the file, line, and rationale. It has an empty state. [Grounding](../server/src/modules/brief/prompt.ts#L244) · [Focus rendering](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/OverviewTab/PrBriefCard.tsx#L126) |
| AC-07 | Verified | Current Intent and usable Blast radius appear in the brief. A full Blast radius map with zero callers is usable. [Evidence composition](../server/src/modules/brief/composition.ts#L57) · [Studio test](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/page.test.tsx#L89) |
| AC-08 | Verified | Studio identifies missing Intent and Blast radius separately and shows partial coverage when applicable. [Studio rendering](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/OverviewTab/PrBriefCard.tsx#L144) · [API test](../server/test/pr-brief.it.test.ts#L134) |
| AC-09 | Verified | The server filters unsupported risk references and focus locations against eligible evidence. [Grounding](../server/src/modules/brief/prompt.ts#L229) · [Grounding test](../server/test/pr-brief.test.ts#L101) |
| AC-10 | Verified | Review focus opens Files changed and reveals the target file in both order modes. [Navigation regression](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/OverviewTab/PrBriefCard.test.tsx#L145) |
| AC-11 | Verified | A current cached brief is restored on read without generation. [API test](../server/test/pr-brief.it.test.ts#L130) · [Browser flow](../e2e/specs/13-pr-brief.flow.json#L38) |
| AC-12 | Verified | A same-revision refresh reads updated inputs and replaces the cache on success. Failure preserves the previous result. [API test](../server/test/pr-brief.it.test.ts#L146) · [Cache publication](../server/src/modules/brief/storage.ts#L58) |
| AC-15 | Verified | Generation resolves the workspace’s `risk_brief` model. [Composition](../server/src/modules/brief/composition.ts#L66) · [API test](../server/test/pr-brief.it.test.ts#L118) |
| AC-16 | Verified | Structured output and saved payloads are checked against their schemas. The client and server contracts match. [Output validation](../server/src/modules/brief/generate.ts#L50) · [Server contract](../server/src/vendor/shared/contracts/brief.ts#L136) · [Client contract](../client/src/vendor/shared/contracts/brief.ts#L136) |
| AC-17 | Verified after fix | The outdated notice remains visible during a pending refresh. See the finding and reload regression above. |
| AC-18 | Verified after fix | Focus reaches the correct source row around Git metadata. See the finding and focus regressions above. |
| AC-19 | Verified | The submission identifies GPT-6 Luna and includes the findings from the independent plan review. [Review record](../pr-why-plan_temporary.md?plain=1#L36) · [Submission PR #30](https://github.com/3anpaln/dev-digest/pull/30) |
| AC-21 | Not applicable | The plan defers expandable risk details. [Approved scope](../pr-why-plan_temporary.md?plain=1#L3) |
| AC-22 | Not applicable | The plan defers the verdict banner. [Approved scope](../pr-why-plan_temporary.md?plain=1#L3) |
| AC-23 | Not applicable | The plan defers the loading skeleton. [Approved scope](../pr-why-plan_temporary.md?plain=1#L3) |
| AC-24 | Verified | Studio uses the localized `brief` message bundle for labels and status messages. [Message bundle](../client/messages/en/brief.json#L1) |
| AC-27 | Not applicable | The plan defers in-product risk links. [Approved scope](../pr-why-plan_temporary.md?plain=1#L3) |
| AC-28 | Verified | An absent target displays the missing-file message. [Studio test](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/OverviewTab/PrBriefCard.test.tsx#L181) |
| AC-29 | Verified | The server deduplicates eligible attachments by path and resolves them at the captured base SHA. [Composition](../server/src/modules/brief/composition.ts#L10) · [API test](../server/test/pr-brief.it.test.ts#L120) |
| AC-30 | Verified | The brief records contributors to sent excerpts, groups them by document type, and restores attribution from cache. [Prompt assembly](../server/src/modules/brief/prompt.ts#L199) · [API test](../server/test/pr-brief.it.test.ts#L137) |
| AC-31 | Verified | Reload resumes a pending attempt and displays the published result without dispatching another request. [API test](../server/test/pr-brief.it.test.ts#L113) · [Studio test](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/OverviewTab/PrBriefCard.test.tsx#L122) |
| NFR-01 | Verified | Tests observe one structured request and one outbound attempt per dispatch across the providers. Brief reads make zero model calls. [Transport test](../server/test/pr-brief.test.ts#L71) · [API test](../server/test/pr-brief.it.test.ts#L109) |
| NFR-02 | Verified | Tests check both byte caps, multibyte clipping, and exclusion of patch text from the observed provider payload. [Input budgets](../server/src/modules/brief/generate.ts#L23) · [Payload test](../server/test/pr-brief.test.ts#L116) |
| NFR-03 | Verified | Publication checks both SHAs and attempt eligibility. The PostgreSQL test covers independent revision changes. [Storage guard](../server/src/modules/brief/storage.ts#L51) · [API test](../server/test/pr-brief.it.test.ts#L165) |
| NFR-04 | Verified | Workspace and repository scope apply to PR access and attachment reads. Tests exercise foreign and cross-linked PRs. [Storage scope](../server/src/modules/brief/storage.ts#L6) · [API test](../server/test/pr-brief.it.test.ts#L103) |
| NFR-05 | Verified | Labeled native controls, a live status region, and visible focus support keyboard use. The browser flow verifies keyboard review-focus navigation. [Card](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/_components/OverviewTab/PrBriefCard.tsx#L48) · [Browser flow](../e2e/specs/13-pr-brief.flow.json#L60) |
| NFR-06 | Verified | Logging uses an explicit event payload with model, provider-attempt count, input bytes, and outcome. The test checks these fields and PR prose exclusion. [Event payload](../server/src/modules/brief/generate.ts#L67) · [Telemetry test](../server/test/pr-brief.test.ts#L131) |

## Plan completion and checks

| Plan item | Status | Evidence |
| --- | --- | --- |
| 1. Revision provenance and contracts | Verified | Snapshot SHAs are persisted and both brief contracts match. [Migration](../server/src/db/migrations/0015_pr_brief_snapshot.sql#L1) · [Snapshot writer](../server/src/modules/pulls/snapshot.ts#L24) |
| 2. Authorization, generation status, and publication | Verified | Scoped routes, coalesced generation, and revision-guarded publication. [Routes](../server/src/modules/brief/routes.ts#L13) · [API test](../server/test/pr-brief.it.test.ts#L103) |
| 3. Evidence assembly and structured request | Verified | Captured context, bounded metadata, grounded output, and one provider attempt. [Composition](../server/src/modules/brief/composition.ts#L10) · [Generation](../server/src/modules/brief/generate.ts#L23) |
| 4. Overview and Files changed | Verified after fix | Follow-up regressions close both findings in this report. |
| 5. Integrated review, guides, and submission | Verified | The implementation review resolved an application-layer database type dependency and a duplicate-attempt race after revision reversion. The API map and Studio guide were updated, and the cross-model review appears in the submission. [Application ports](../server/src/modules/brief/ports.ts#L17) · [Revision reversion test](../server/test/pr-brief.it.test.ts#L199) · [API map](../server/README.md#api-map-starter) · [Studio guide](../client/specs/pr-detail.md?plain=1#L10) |

| Directory | Command | Observed result |
| --- | --- | --- |
| `client/` | `pnpm test` | 79 passed after both fixes, including the reload regression and both diff order cases. |
| `client/` | `pnpm typecheck`, `pnpm build` | Both passed after the fixes. |
| `server/` | `pnpm exec vitest run --exclude '**/*.it.test.ts'`, `pnpm typecheck` | 287 tests passed and typecheck passed at `fdeceac`. |
| `server/` | `pnpm exec vitest run .it.test`, then `pnpm exec vitest run test/pr-brief.it.test.ts` | 59 PostgreSQL tests passed in the implementation run. The affected PR Brief integration test passed again after the final server changes. |
| `reviewer-core/` | `npm test`, `npm run build` | 42 tests passed and the build passed at `fdeceac`. |
| Repository root | `bash scripts/e2e.sh` | 13 flows passed during implementation, including PR Brief restore, keyboard focus, actual scrolling, and file fallback. The follow-up fixes were verified with Studio tests. [PR Brief flow](../e2e/specs/13-pr-brief.flow.json) |

## Remaining coverage gaps

- Dedicated Studio assertions for risk links and empty risk and focus states.
- Keyboard-only browser coverage for Generate and Refresh, and browser coverage of the no-newline marker case after the fix.
- Telemetry assertions that independently confirm exclusion of attachment content, patch content, and raw model output, plus a cache-read logging assertion.
- Dedicated fixtures for smaller model input limits, truncated provider responses, and cache write failures.

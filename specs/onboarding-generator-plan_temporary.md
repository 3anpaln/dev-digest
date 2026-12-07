# Development Plan · Onboarding Generator

**Temporary · Pending approval**  
**Execution mode:** Single-agent

Implement [SPEC-02](onboarding-generator.md). Studio generates a five-section tour on demand from one published revision of the repository’s default branch. The last successful tour stays visible during regeneration and after failure.

Confirmed decisions are latest-tour links through normal Studio workspace access, eligibility for stable partial indexes with a coverage notice, and Studio-only publication without repository-folder export.

## Implementation

1. **Define the API and storage.** Add workspace-scoped `GET /repos/:repoId/onboarding` and `POST /repos/:repoId/onboarding/generate` in the module registry. GET returns index readiness, current attempt, and saved tour independently. POST returns `202` with the new or already-active attempt. Proposed permissions follow Project Context. Owners and members can generate, and viewers can read and share. Update both vendored contracts and validate model output separately. Reuse the existing onboarding row with a versioned JSON payload and the existing generation timestamp. Preserve legacy rows until successful replacement and show a regeneration state when their revision is unverifiable. The planned storage shape requires no migration.
2. **Make attempts durable and publication atomic.** Under a workspace-scoped repository lock, return the active attempt or insert one job with branch, revision, provider, and model captured. Schedule it after commit. Give onboarding an opt-in job runner path with separate queue and running deadlines, conditional status changes, and manual retries. Recover expired jobs without treating process startup as proof another worker has stopped. In one transaction, verify that the scoped attempt is current and within its deadline, publish the validated tour and metadata, and mark the job successful. Fence late results. Wire the use case through narrow persistence, index, Git, model, and scheduling ports.
3. **Ground the tour in one revision.** Read published index status, SHA, ranks, and graph facts in one bounded repo-intel snapshot. Reject missing, publishing, failed, disabled, stale-format, or inconsistent revisions. If the queued revision becomes unreadable, fail recoverably. Read eligible regular UTF-8 files at the pinned SHA, exclude secret-bearing paths and detected credentials, and corroborate runtime relationships with source. Validate structured model output against server-assigned evidence records. Use exact source-backed setup commands and verified paths and edges. Build the flowchart server-side, keep explanatory text if rendering fails, and retain every heading with a section-specific notice when evidence is sparse.
4. **Build the Studio journey.** Add **Workspace → Onboarding Tour** at `/repos/[repoId]/onboarding`, preserve the page on repository switches, and keep `/onboarding` for adding repositories. Poll active attempts with repository-keyed queries and keep the saved content visible. Show branch, abbreviated SHA, generation time, available indexed-file count, and stale or partial status. Provide applicable retry, resync, and model-settings actions. Render **Architecture overview**, **Critical paths**, **How to run locally**, **Guided reading path**, and **First tasks** in order. Use keyboard-operable disclosures and **On this page** navigation that reveals the target, commit-pinned file links, inert content, and accessible feedback for share and command copy actions.
5. **Verify the integrated feature.** Add a saved-tour fixture to the local and CI seeded stack and a browser flow without a model key. Document the API and Studio behavior. Review ownership, dependency direction, workspace scope, and transactional publication. Resolve review findings, rerun affected checks, and verify the final candidate against the approved plan.

## Verification

| Check | Coverage and commands |
| --- | --- |
| V1 · Server unit and route tests | AC-02–03, AC-08–10, AC-14–16, AC-18–21, NFR-02–04. In `server/`, run `pnpm exec vitest run --exclude '**/*.it.test.ts'`. Cover model selection, zero dispatch on read or ineligible state, bounded Git reads, evidence validation, and recoverable errors. |
| V2 · PostgreSQL integration | AC-03–07, AC-09, AC-11, AC-21, NFR-02–03. In `server/`, run `pnpm exec vitest run .it.test` with Docker and pgvector. Cover concurrent requests, revision changes, workspace isolation, atomic publication, timeout and restart recovery, late completion, retention, and retry. |
| V3 · Studio tests | AC-01–02, AC-05, AC-08, AC-10–13, AC-15, AC-17–20, NFR-01 and NFR-04. In `client/`, run `pnpm test` for repository switching, page states, exact clipboard text and feedback, pinned URLs, navigation, and inert rendering. |
| V4 · Seeded browser checks | AC-01, AC-11–15, AC-17–18, AC-20, NFR-01 and NFR-04. From the root, run `bash scripts/e2e.sh` with Docker and agent-browser. Exercise Workspace navigation, direct links and reload, desktop and narrow layouts, keyboard controls, and add-repository regression coverage. |
| V5 · Integrated review | Run `pnpm typecheck` in both packages and `pnpm build` in `client/`. Check contract parity and architecture, then trace AC-01–21 and NFR-01–04 against the integrated candidate. |

## Proposed limits and open evidence

- Cap discovery at 25,000 tracked entries or 4 MiB, evidence at 24 files and 128 KiB total with 16 KiB per file, and graph input at 40 ranked paths and 100 edges. Cap serialized model input at 32 KiB and output at 4,096 tokens and 32 KiB. Expire queued work after five minutes and running work after 120 seconds. Give the provider up to 75 seconds within the running deadline.
- Measure time to find the entry point, complete a documented startup check, and identify a first task across a documentation-only repository, a service, and a monorepo. Named pilot repositories, baseline, and outcome target are open.
- The two mockups named in the spec were unavailable in the checkout. Use the documented layout and interaction requirements for implementation. Direct visual comparison requires the attachments.

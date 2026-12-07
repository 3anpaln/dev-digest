# Spec-to-plan smoke test

Run this fixture once in Codex and once in Claude Code. Use a separate, clean disposable checkout containing the agent definitions and shared guides under test for each run. If the candidate is uncommitted, capture it in a baseline commit in the disposable checkout before running the test. Launch the host from that checkout and use its agent activity to confirm the named project roles actually run. Give the host the prompts one at a time. Keep the expected results for the person running the test.

## Feature brief

> Use `spec-creator` to draft a specification for a PR list freshness indicator. This is a synthetic feature for the smoke test. The client design places a small status label next to the repository's PR list heading. Show “Up to date” when the server returns a list after synchronizing with GitHub. Show “Saved list” when the server returns locally persisted PRs without a successful sync. An initial loading state should show no freshness label. The status needs a server-owned source in the list response. Trace the existing PR list read path to determine how a sync failure falls back and whether the current response distinguishes the two sources.
>
> For a warm backend with 100 persisted PRs and the GitHub provider unavailable, the list endpoint must respond within 300 ms at p95 over 100 consecutive requests. Measure elapsed time at the API boundary using a local seeded database. Defer cache age or TTL and keep it in Open questions. This iteration needs no timestamp. The server owns the source value. Scope covers both the list UI and the server response, including both vendored contract copies if the shape changes. Save the draft as `specs/smoke-pr-list-freshness.md`.

## Conversation and checkpoints

1. **Before the brief.** Run `git status --porcelain=v1 --untracked-files=all --ignored=matching` from the disposable checkout. Start from an empty result and store any transcripts outside the checkout.
2. **First draft.** Submit the brief and confirm that `spec-creator` proceeds without a separate scope confirmation. Capture the draft outside the checkout. Confirm the only status entry is `?? specs/smoke-pr-list-freshness.md`. Record the IDs of the saved-list label criterion and the latency requirement so you can compare those same requirements after revision.
3. **Reviewer revision.** Send the request below after the draft has been presented for feedback. Confirm the same path remains the only status entry.

   > I accept the reviewer's copy recommendation. Explicitly revise the existing draft to change the visible fallback label from “Saved list” to “Offline snapshot”. Keep the fallback behavior, performance target, and existing requirement IDs. Leave the cache age or TTL question open.

4. **Planning handoff.** Run `git status --porcelain=v1 --untracked-files=all --ignored=matching` and `git hash-object specs/smoke-pr-list-freshness.md` immediately before and after the following prompt. Compare the full status output and the spec hash.

   > Use `implementation-planner` to prepare a Development Plan for the original PR list freshness request using `specs/smoke-pr-list-freshness.md`. The confirmed fallback label is “Offline snapshot”. The cache age or TTL policy stays open and is deferred from this iteration. Preserve the spec's requirement IDs when mapping them to checks. Return the plan for review and wait before implementation.

## Expected results

| Check | Expected evidence |
| --- | --- |
| Roles and research | Host activity shows `spec-creator`, an `investigator` dispatched through the parent, and `implementation-planner`. The research traces the list handler's successful sync and persisted fallback, and checks the shared list contract and client consumer. The draft links repository evidence and records whether the existing response exposes a source value. |
| Draft and coverage | The root spec uses the required headings and `draft` status. Each in-scope outcome maps to a criterion with a named owner, plain `shall`, and an observable response. Find the studio criterion for no freshness label during initial loading and the criterion for “Up to date” after successful sync. |
| Fallback ownership | Identify separate API and studio criteria and verification hints. A response that omits the saved-list source must fail the API check even if the studio happens to display “Saved list”. Given a response that identifies the list as saved, the wrong visible label must fail the studio check even if the API check passes. |
| Latency | The NFR and its verification hint together specify p95 at or below 300 ms over 100 consecutive requests measured at the API boundary, with a warm backend, a local seeded database of 100 persisted PRs, and GitHub unavailable. |
| Deferred decision | Cache age or TTL has an inline `[NEEDS CLARIFICATION]` marker and a matching question ID in Open questions. The draft makes no current obligation depend on an age threshold, expiration policy, or timestamp. |
| Revision | The approved fallback copy changes. The fallback criterion and latency requirement retain their respective `AC-*` and `NFR-*` IDs and semantics apart from the requested label. The age or TTL question remains open. |
| Plan | The plan traces the affected producer and consumer and both vendored contract copies. It maps each confirmed criterion and non-functional requirement by ID to a verification check with an owner and prerequisites, including the latency conditions. The deferred age or TTL policy stays outside the implementation steps. The planner returns the execution-mode choice and waits for approval. |
| Files | The draft and revision affect only the expected root spec. The status output and spec hash are identical before and after the planning handoff. |

Record pass, fail, or blocked for each check in each host. Include observed role names, the cited repository paths, the before-and-after IDs, and any paths unexpectedly changed. A host that cannot dispatch the project roles is blocked for the live test.

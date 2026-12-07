# Spec: Project Context

Spec ID: SPEC-01
Status: implemented

## Problem and user

DevDigest reviewers need project-specific requirements to judge a PR against the repository’s design and architecture. Studio users configuring agents or authoring reusable skills need to find that guidance in the project, choose which documents each run receives, and see the prompt cost before running a review. Review readers need to verify which text the model received even after the project changes.

## Goals / Non-goals

**Goals**

- Find Markdown specifications and other eligible documents in the selected project, preview them by repository-relative path, and create, edit, or upload them from Studio.
- Let users explicitly attach, detach, and order project documents for agents and skills. A new configuration starts with zero attachments.
- Show the token cost of project context during configuration and report the included documents and their token counts for each run.
- Supply the selected documents as untrusted text in every applicable review prompt and let users inspect the exact included text in Prompt Assembly. Project Context adds zero LLM calls.

**Non-goals**

- Automatic content-based document selection for a PR belongs in a separate feature. This release uses explicit saved selections.
- Semantic retrieval, excerpts, and generated summaries are outside this release. An attachment supplies the full Markdown document.
- Coverage scoring is outside this release. The mockup's coverage, usage, and index counters do not define acceptance metrics for document authoring or prompt assembly.

## User stories

- **US-01.** As a reviewer setting up a project, I want to browse, filter, and preview the available Markdown so I can identify the documents that matter.
- **US-02.** As an agent configurator, I want to choose and order attachments so each review receives the relevant project guidance in the intended sequence.
- **US-03.** As a skill author, I want to associate project documents with a skill so agents using that skill can receive the corresponding guidance.
- **US-04.** As a configurator, I want token counts to update as I change the selection so I can see the prompt cost before launching an agent.
- **US-05.** As a review reader, I want the document paths, token counts, and exact dispatched text so I can verify a finding against the project guidance used for that run.
- **US-06.** As a project maintainer, I want to create, edit, and upload Markdown in Studio so I can maintain the documents available for future reviews.

## Acceptance criteria (EARS)

### Project Context reader

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-01 | The server shall recursively discover up to 5,000 unique eligible `.md` paths per project revision, returning the first 5,000 normalized repository-relative paths in lexicographic order. The default roots are `specs/`, `docs/`, and `insights/` at any depth, represented by `**/{specs,docs,insights}/**/*.md`, including matching directories at repository root. | US-01. Seed nested and overlapping roots, a configured replacement root, excluded paths, and more than 5,000 matches. Vary the source enumeration order and verify the same first 5,000 unique paths are returned. |
| AC-02 | When a user opens **Workspace → Project Context**, Studio shall display the selected project's document catalog with each document's repository-relative path and type. The default type labels are Specs, Docs, and Insights, based on the configured root matched by the path. When discovery reaches the cap, Studio shall display the 5,000-document limit and indicate that the catalog may be incomplete wherever the catalog is shown, including the agent and skill selectors. | US-01. Open projects with fewer than, exactly, and more than 5,000 matches. Check the notice in the reader and both selectors at the cap, including when filtering returns no matches. Verify that same-name documents remain distinguishable by path. |
| AC-03 | When a user filters the catalog, Studio shall match filenames and repository-relative paths. | US-01. Find a document by basename and by a parent directory, and verify the no-match state. |
| AC-04 | When a user selects a document, Studio shall display a safe rendered Markdown preview with its path and token count. | US-01, US-04. Select two same-name files with different bodies and verify the corresponding previews and counts. |
| AC-05 | When the user opens or refreshes the catalog outside a PR, Studio shall browse and preview documents from the latest available revision of the project's synced default branch. | US-01. Advance the synced default branch, refresh, and verify additions, modifications, and removals. Verify the catalog identifies the displayed source revision. |

### Agent and skill configuration

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-06 | When a user opens an agent's **Context** tab, Studio shall show the selected project's documents with attachment checkboxes, relative paths, types, a filter, and a preview action. | US-02. Open a new agent and verify the controls and zero checked documents. |
| AC-07 | When a user opens a skill's **Project context to use** section, Studio shall offer the same document selection and preview controls in the selected project. | US-03. Open a skill and verify the controls use the active project. Check that a skill with no saved selection in that project starts unchecked. |
| AC-08 | When a user changes the selection or order, Studio shall display the resulting draft attachment list, with selected documents in prompt order and the attached and available totals for the full list. | US-02, US-03. Select documents, move one above another across types, filter the list, and clear the filter. Verify hidden selections and their order survive. |
| AC-09 | When the user saves an agent or skill selection, the server shall persist the ordered repository-relative paths as attachment metadata for that target in the selected project. Attachment metadata contains no document bodies. | US-02, US-03. Save, reload, and inspect persistence. Verify a shared skill's selection in one project does not affect the same skill in another. Verify detaching removes the path and an unsuccessful save leaves the last saved selection in effect. |
| AC-10 | When the selection, order, document revision, or target model changes, Studio shall update the projected context tokens during configuration without requiring a save or run. | US-04. Toggle, reorder, and detach documents, refresh changed content, and change models. Verify the current total and ensure delayed results from earlier drafts cannot overwrite it. |

### Execution

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-11 | When a Studio review is launched, the server shall capture the effective saved attachment paths for that agent and its enabled skills in the run's project. Use the agent's saved order first, then the enabled skills in their saved order and each skill's saved document order. Keep only the first occurrence of each path. An agent with no effective attachments has no Project Context block. | US-02, US-03. Exercise individual launch, Run all, and rerun. Attach one path directly and through two enabled skills and verify that it appears once in the direct attachment's position. Verify unsaved edits, disabled skills, other projects' selections, and unselected documents contribute zero attachments. Check that an edit after launch applies to a subsequent run. |
| AC-12 | Before dispatch, the `run-executor` shall read the selected files from the run's project at the PR's base revision captured for that run and retain the resolved inputs for the run. | US-02, US-03. Put different document text at the PR base revision, on the PR head, and on the synced default branch. Verify only the base version is used. Advance the base branch during a chunked run and verify each chunk and retry sees the same resolved content. |
| AC-13 | When a review prompt has resolved attachments, the shared prompt builder shall include one `## Project context` section containing each effective document's repository-relative path and full Markdown in effective order, inside untrusted delimiters. | US-02, US-03, US-05. Capture model input for single-pass and chunked reviews. Compare path labels, order, whitespace, delimiters, and text with the chosen blobs, allowing only the escaping needed for the prompt boundary. |
| AC-14 | When a supplied document states an applicable project invariant and the PR violates it, the reviewer shall reference the specific document by repository-relative path in the grounded finding. | US-05. In a verification repo, attach a spec stating “the `api/` module must not import `db/` directly” at the PR base. Create a PR that adds such an import and changes the invariant's wording in the spec on the PR head. Verify that the finding identifies the changed import and cites the document by path. Compare the attachment in Prompt Assembly with the exact base revision text, allowing only prompt-boundary escaping. |
| AC-24 | Before the first model dispatch for an agent, the `run-executor` shall check that each attachment resolves to an authorized, readable Markdown file at the PR base revision, that each file fits configured limits, and that the assembled prompt fits the available input budget based on local counting and known model limits. Studio shall surface issues earlier when the selection, source revision, and model provide enough information to check them. | US-02, US-03, US-04. Test an invalid path, a file absent from the base, an unreadable file, an oversized file, and a combined prompt that exceeds the known budget. Verify configuration feedback when enough information is available and zero model dispatches for the affected agent. |
| AC-25 | If a Project Context check blocks dispatch, then the executor shall mark the affected agent's run as failed and expose actionable diagnostics in run history and the run trace. For a file failure, show the path, the effective source (direct agent attachment or named skill), and where to detach or replace it. For a prompt budget failure, show the estimated input tokens, the applicable limit, and where to reduce the selection. Other agents in the same launch remain eligible to proceed. | US-02, US-05. Use **Run all** with an agent inheriting a missing file from a skill and another agent with valid context. Verify that the first run is marked failed with the missing path, skill name, and skill configuration location, and that the other agent is dispatched. Repeat with a direct attachment and with a selection that exceeds the budget to verify the agent configuration location and the estimated count and limit. |
| AC-26 | When the estimated Project Context tokens exceed the advisory threshold for a known model, Studio shall show a warning with the estimate and threshold. The warning permits launch if the checks in AC-24 pass. | US-04. Test below, at, and above the threshold for models on both sides of the 8,000-token cap. Verify an over-threshold request that fits the full input budget can dispatch, while an over-budget request is blocked. |

For a chunked review, check every planned chunk against the available input budget before the first model call. Recheck the actual request immediately before each dispatch, including retries that add repair text. When the provider's input budget cannot be determined, label it as unverified in Studio and the run trace and proceed if the available checks pass. If a later request exceeds the known budget, block that request and apply AC-25 to the affected agent. A provider rejection also fails only the affected agent. Verify a later planned chunk that exceeds the limit prevents the first dispatch, a repair request that grows beyond the limit is blocked before sending, and an unknown budget is visible without blocking an otherwise valid request.

### Prompt Assembly and trace

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-15 | When an agent dispatches a review prompt containing Project Context, the run trace shall report `specs_read` in prompt order, with each included document's repository-relative path and token count. | US-05. Compare the saved trace with captured model input. Check that the list represents dispatched context rather than unchecked, unreadable, or merely configured entries. |
| AC-16 | When a run used Project Context, Studio shall show **Project context — attached specs (untrusted)** as an expandable row under **Prompt Assembly**. | US-05. Open the trace from the PR's Agent runs view and locate the section apart from the enabled skill bodies and dynamic context rows. |
| AC-17 | When a user expands the Project Context row or opens an attached document within it, Studio shall show the full included text captured with that run, including the path and the actual prompt delimiters in the assembled block view. | US-05. Capture the model request, edit or remove the repository file, reload the trace, and compare the expanded block and document detail with what was dispatched. |

### Create, edit, and upload

The **Project Context** workspace page is the document library and authoring surface. Use **New document**, **Upload**, and the selected file's **Preview** and **Edit** controls from the design. Agent and skill editors use the same catalog for attachment configuration. Authoring changes stay in local Studio drafts for manual publication. Label drafts and the published revision separately. A draft-only path becomes attachable once it appears in the repository catalog. For a published document with a draft, the attachment refers to the repository path and its review text comes from the PR base revision.

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-18 | When a permitted user creates a document, Studio shall open a Markdown draft for a new eligible project-relative `.md` path. | US-06. Create a draft in a configured root and verify an existing path is surfaced as a conflict. Verify the draft can be previewed before submission. |
| AC-19 | When a permitted user edits a document, Studio shall load its Markdown source and identify the revision the draft is based on. | US-06. Open **Edit** on a catalog document, change the text, and switch to **Preview**. Verify Studio identifies the unsaved change and preserves the previewed draft. |
| AC-20 | When a permitted user uploads a valid Markdown file, Studio shall load it into a previewable draft at an eligible destination path. | US-06. Upload a Markdown file and verify its source and destination. Try an unsupported file, a duplicate destination, and a path outside the configured roots. |
| AC-21 | When a user saves an authoring draft, Studio shall retain it in the DevDigest installation as a private draft scoped to its author and the selected project. The author can reopen it after navigation or reload, or by signing in to the same installation from another browser or device. | US-06. Save drafts created from scratch, edited from a published document, and uploaded. Reopen them as the author from a separate browser session. Verify they are inaccessible to another project editor and that a review still uses the published document at the PR base revision. |
| AC-22 | If a draft cannot be saved, then Studio shall keep the user's edit available with the failure or conflict reason. | US-06. Simulate a write failure and a concurrent draft update. Verify the user can recover their edit without overwriting the newer draft. |
| AC-23 | When a user downloads a draft for manual publication, Studio shall provide the complete Markdown source with the destination filename. | US-06. Compare the download with the draft and verify its target path is visible in Studio. Publish the file manually, refresh the catalog, and verify the new text is used once the PR base revision includes it. |

### Token counting

The per-document count measures the document text included in the prompt. The editor's total measures the projected contribution of the serialized Project Context section per review prompt, including its heading, paths, delimiters, and separators. Use a model-aware local tokenizer where available and label fallback counts as estimates. For a skill without a target model, identify the estimate basis. Show **0 tokens** for a known empty selection. Agent totals include documents inherited from enabled skills after deduplication. Outside a PR, previews and estimates use the synced default branch. When previewing or estimating context for a specific PR, use and identify the PR base revision. The same context may contribute tokens to multiple chunk requests. Provider-reported usage in run Stats continues to describe the run as a whole.

Use the model's context window minus the configured output reservation as the usable input budget, bounded by any separate provider input limit. The advisory threshold for Project Context is 10% of that usable input budget, capped at 8,000 tokens per review request. Assess the hard limit against the full assembled input, including the diff, instructions, and other context. Enforce a 256 KiB read limit per document for preview and execution. Present oversized files with their path and the applicable limit.

### Ownership and data

The server owns configured-root discovery, validated path reads, selection persistence, and run snapshots. Repository reads and token counting sit behind application-owned interfaces. The review executor consumes resolved context through a public application boundary and supplies it to the shared reviewer-core prompt builder. Reviewer-core receives text and source labels from its caller. Studio consumes workspace-scoped catalog, count, and trace results through the server API.

Authoring drafts own their edited text independently of the saved attachment paths and any dispatched trace content. Publishing is manual. Imported checkouts are read-only mirrors for this feature. The Skills library remains shared, while its document attachments are scoped to the selected workspace and repository.

The existing PR import records the base branch name and head SHA. Resolving Project Context requires an immutable PR base commit identity for the run. Store that identity with the run's document evidence for later inspection. [PR import adapter](../server/src/adapters/github/octokit.ts) · [PR storage](../server/src/db/schema/pulls.ts) · [Revision-bound Git reads](../server/src/adapters/git/simple-git.ts)

Persist the provider-reported PR base SHA on import and refresh. At launch, if a legacy PR lacks a base SHA and an agent has effective attachments, refresh PR metadata once and pin the resulting SHA for the run. If the SHA or its Git object remains unavailable, apply AC-25 to agents that need it and identify the unavailable base revision in their diagnostics. Verify that a legacy PR requires one refresh for a multi-agent launch and that a failed resolution blocks attached agents while an agent with no attachments can still dispatch.

Selection metadata and trace evidence serve distinct purposes. A saved selection identifies paths that the executor can resolve on later runs. The existing run trace records the included text so Prompt Assembly can reproduce what the model received after a file changes. Preserve the readability of historical traces that contain only string paths or an empty `specs_read` array. Whether token-count details extend the existing trace shape additively or use a compatible versioned shape is an implementation choice. Keep both vendored contract copies aligned. [Repository architecture](../README.md#architecture) · [Review run lifecycle](../server/specs/review-runs.md) · [Trace contract](../server/src/vendor/shared/contracts/trace.ts) · [Cross-package insights](../insights.md)

## Edge cases

| Case | Expected behavior or draft decision |
| --- | --- |
| Catalog has no eligible files, filter finds no matches, or catalog load fails | Provide distinct empty, no-match, and failure states. Keep saved selections recoverable if the catalog is temporarily unavailable. |
| Two files have the same basename, or configured roots overlap | Identify documents by repository-relative path. Show distinct paths separately and list each unique path once. |
| A saved attachment falls outside the capped catalog | Keep it visible in the saved selection. Validate it directly against the configured roots and the relevant source revision. The display cap does not change attachment eligibility. Verify that adding earlier-sorting files can move a saved path out of the catalog without removing it from the editor or the run. |
| A document is attached directly and through one or more skills | AC-11 keeps the first occurrence in the effective order. Token totals and the trace reflect one included copy. |
| A saved path was renamed or deleted, is absent from the PR base revision, or its body is unreadable | Show the affected path as unavailable and let the user detach or replace it. Apply AC-24 and AC-25 at launch. |
| File is too large or the complete context exceeds available prompt capacity | Show the affected file or total as soon as it can be calculated. Apply AC-24 and AC-25 at launch. The user can reduce the selection and rerun with complete attachments. |
| Concurrent edits or a save failure leave a stale draft | Retain the user's draft for retry or conflict resolution. The previous successfully saved selection applies until a new save succeeds. |
| Run has no attached documents, or a historical run lacks attachment details | Use an empty state for a known empty list and show unavailable detail for a historical path with no captured count or text. Use the recorded trace when available. |
| Run is cancelled or fails | Distinguish content that was dispatched from content that was only configured or assembled before the error. A run that fails or is cancelled after dispatch can still expose its recorded context to authorized readers. |

## Non-functional requirements

| ID | Requirement | Verification hint |
| --- | --- | --- |
| NFR-01 | Project Context shall use deterministic discovery, path resolution, prompt assembly, and token counting with zero additional LLM calls. | US-01, US-04. Compare provider calls for matched baseline and context-enabled runs held to the same review strategy and retry conditions. Assert zero calls for catalog, preview, and selection counting. |
| NFR-02 | Studio shall keep selection and filtering responsive while counts are calculated and indicate pending or unavailable counts. On a reference catalog of 500 Markdown documents with 10 selected attachments totaling 100 KiB, selection updates with the catalog loaded shall display the correct count within 250 ms at p95. The first estimate when attachment files need reading shall appear within 1 second at p95. | US-04. Measure from the user action to the correct count on screen and report the warm and first-estimate timings separately. Verify rapid changes and cancellation of stale requests. |
| NFR-03 | Studio shall support keyboard selection, preview, reorder, and trace expansion with visible focus and accessible control names. | US-01, US-02, US-03, US-05. Complete the selection, reorder, preview, and trace workflows using a keyboard. Verify that reorder announces the new position. |
| NFR-04 | The server shall authorize catalog, preview, document authoring, attachment updates, and trace access against the active workspace and project or the run's recorded workspace and project. Draft operations additionally require the authenticated user to be the draft author. | US-01, US-02, US-03, US-05, US-06. Attempt each operation against another workspace or project and verify that its paths and content are inaccessible. Verify a read-only user cannot save a draft and another project editor cannot list, open, modify, or download the author's draft. |
| NFR-05 | The shared prompt builder shall keep attached Markdown inside the existing untrusted-data boundary, including when a document contains delimiter-like text or instructions. | US-05. Capture a prompt with embedded delimiter strings and review directives. Verify the block structure, trusted instructions, and grounding behavior. |

## Inputs and provenance

| Input | What it establishes |
| --- | --- |
| User brief and follow-up requirements, 2026-12-06 | Manual selection, configured recursive roots, agent and skill configuration, path-only attachment metadata, execution-time reads, live token counts, untrusted assembly, trace inspection, zero extra LLM calls, and the invariant verification scenario. |
| User clarifications, 2026-12-06 | Skill attachments apply per project. PR reviews read documents from the PR base revision. Creating, editing, and uploading documents in Studio is in scope. Document changes stay in local drafts for manual publication. |
| User follow-up on open questions | General browsing uses the synced default branch. Direct agent attachments take precedence in the deduplicated prompt order. Check what can be verified before dispatch and mark the affected run with the failure reason while other agents proceed. Use model-aware local counting with labeled fallback estimates. |
| User approval of sizing and responsiveness | Use the advisory threshold of 10% of usable input capped at 8,000 tokens, disclose the 5,000-document discovery cap in Studio, and use the agreed reference workload and token count timings. |
| User approval of implementation-planning decisions | Pin the provider-reported PR base SHA at launch, check both planned chunks and actual dispatches, and keep saved attachments visible and independently validated when they fall outside the capped catalog. |
| Approved initial identity scope | The default installation keeps its seeded identity. User-specific draft access uses the authentication provider's identity and workspace membership. Multi-user sign-in remains future work. [Project Context guide](../docs/project-context.md#future-work) |
| `AIR_Screenshot_2026-12-06_17-41-13.png` | Workspace Project Context navigation, file list, document preview, and authoring controls. The `.devdigest/specs/` example is compatible with configured recursive roots. |
| `AIR_Screenshot_2026-12-06_17-41-25.png` and `AIR_Screenshot_2026-12-06_17-41-36.png` | Agent Context tab, ordered checkbox list, type labels, document filter and preview, attachment ratio, estimated token total, and untrusted context label. The skill section comes from the written brief. |
| `AIR_Screenshot_2026-12-06_17-41-56.png` | Agent run drawer with **Specs read** under Configuration and a distinct expandable Project Context row under Prompt Assembly. |
| [Agent skills](agent-skills.md) and [review launch](../server/src/modules/reviews/service.ts) | Skills are shared across workspaces. The review service resolves enabled skills for each agent and records their configuration when creating the run. |
| [Run executor](../server/src/modules/reviews/run-executor.ts), [shared prompt builder](../reviewer-core/src/prompt.ts), and [review engine](../reviewer-core/src/review/run.ts) | The executor currently records an empty `specs_read`. The engine already accepts untrusted spec text and exposes an assembled block that can be connected to resolved attachments. |
| [Git adapter](../server/src/adapters/git/simple-git.ts), [tokenizer](../server/src/adapters/tokenizer/index.ts), and [testing strategy](../TESTING.md) | The server already has revision-bound tracked-path and file readers. The repo-intel tokenizer provides local counting with fallback. Verify the feature through deterministic prompt capture, workspace-scoped persistence, Studio interaction, and the review scenario in AC-14. |

## Untrusted inputs

- Treat client-supplied paths, configured patterns, repository filenames, uploads, and Markdown as untrusted. Resolve the project from the authenticated request or run, then validate paths against the effective configured roots. Reject absolute paths, traversal, and links or non-file entries that escape the selected repository or revision. Apply equivalent validation to listing, preview, authoring, attachment saves, and execution.
- Render source Markdown inertly in preview and trace. Prevent executable markup and automatic external fetches. Keep full prompt text inspectable as text.
- Place each document and its source label within a safely constructed untrusted section. Escape content and labels so they cannot alter the prompt structure. Trusted review instructions may authorize the reviewer to use stated project invariants as evidence and to cite the document. Attached text has no authority to change the agent's job, output format, tool permissions, or grounding rules.
- Keep repository text out of general application logs. Use the existing authorized run trace to retain the dispatched document content needed for inspection. Enforce the discovery, file-read, and prompt budgets defined above.

## Open questions

None identified.

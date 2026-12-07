# Spec: Onboarding Generator

Spec ID: SPEC-02

Status: draft

## Problem and user

A developer joining an unfamiliar repository needs to understand how it fits together, start it locally, and find a manageable first task. The relevant information can be scattered across documentation, configuration, and source. The Onboarding Tour gives the developer one starting point with evidence they can open at the revision used to generate it.

## Goals / Non-goals

**Goals**

- **G-01.** Help a newcomer explain the main components and trace a representative path through the code.
- **G-02.** Make the documented local setup and first reading steps usable from one page.
- **G-03.** Give the newcomer a small first task with a way to check their work.
- **G-04.** Let a maintainer refresh the saved tour and share access to it through the repository's workspace.

**Non-goals**

- Adding a repository remains its own journey at `/onboarding`.
- Setup commands are for the developer to review and run manually. Task assignment, issue creation, and repository edits are outside the tour workflow.
- Public publishing, tour version history, and branch selection are outside the proposed first release. Q-01 covers the link behavior. Q-04 covers repository-folder export.

## User stories

- **US-01 · G-01.** As a new contributor, I want an architecture overview and a shortlist of important files so I can trace how the repository works.
- **US-02 · G-02.** As a new contributor, I want sourced setup commands and an ordered reading path so I can start the project and learn it in a sensible sequence.
- **US-03 · G-03.** As a new contributor, I want suggestions for small tasks with completion checks so I can start contributing.
- **US-04 · G-04.** As a maintainer, I want to regenerate the tour against newer code and share it with someone who already has access to the repository in Studio.

## Acceptance criteria (EARS)

The brief and mockups establish the five sections, their order, and the visible actions. The criteria below also specify proposed first-release behavior. The draft assumes one current saved tour per workspace repository, manual generation against the synced default branch's published index, and a link to the current tour. The open questions record where these decisions still need approval.

### Workspace and generation

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-01 | When a user chooses **Workspace → Onboarding Tour**, Studio shall open the selected repository's tour at `/repos/:repoId/onboarding` and identify that repository in the title and breadcrumb. | US-01. Switch between two repos and open each URL directly. Exercise the repo selector, missing-repo state, and the existing add-repository page. |
| AC-02 | When an eligible repository has no saved tour or previous attempt, Studio shall offer **Generate onboarding tour**. | US-01. Open a newly indexed repository and verify the action is available. Confirm opening or reloading the page makes zero model calls. |
| AC-03 | When a user selects **Generate onboarding tour** or **Regenerate**, the server shall start a background attempt for the selected repository using its configured Onboarding Tour feature model or the registry default. | US-04. With provider doubles, verify the acknowledgement arrives before completion and each settings case selects the correct provider and model. |
| AC-04 | While a generation attempt is queued or running, the server shall return that attempt for duplicate generation requests for its repository. | US-04. Submit concurrent requests from two sessions and verify one attempt and one generation workflow. |
| AC-05 | When Studio opens a tour, it shall show the current attempt state and the last successfully saved tour, when present. | US-04. Reload and switch repositories during a slow attempt. Verify queued or running feedback and the old tour remain visible, and that completion updates the page. |
| AC-06 | When an attempt succeeds, the server shall atomically publish one validated tour with its branch, source commit, generation time, and index metadata from that attempt. | US-04. Persist a successful regeneration and reload through the normal API. Verify the content and metadata change together and links use the saved commit. |
| AC-07 | If generation fails or is interrupted, then the server shall record a retryable failure while preserving the last published tour. | US-04. Exercise a provider error, malformed output, timeout, worker restart, and late completion. Verify a failed or superseded attempt cannot publish and a fresh attempt can succeed. |
| AC-08 | If the tour cannot load or an attempt fails, then Studio shall identify which operation failed and offer the applicable retry or recovery action. | US-04. Simulate a failed read, a first-attempt failure, and a failed regeneration. Unconfigured provider guidance directs the user to Feature Models or provider settings. |
| AC-09 | When generation begins, the server shall pin a single published index revision of the synced default branch for index facts, tracked files, and source links. [NEEDS CLARIFICATION] Q-02 covers degraded-index eligibility. | US-01, US-04. Advance the branch and start index publication during a blocked attempt. Verify a result uses evidence from one SHA throughout or the attempt fails recoverably. |
| AC-10 | If generation is unavailable because the repository has no eligible index revision, then Studio shall surface the index status and offer the applicable existing refresh or resync path. | US-04. Use an indexing repository and a failed-index repository. Verify the distinct states, that model dispatch is skipped, and that the saved tour is available when one exists. |
| AC-11 | When a saved tour is shown, Studio shall identify its source branch and abbreviated commit, the indexed-file count if available, and when the tour was generated. | US-04. Compare header metadata to the saved result. Advance the published index and verify the UI marks the tour as older and offers regeneration. Tour age uses generation time. Indexed-file count describes the source index. |
| AC-12 | When a user activates **Share link** on a saved tour, Studio shall copy the repository-scoped tour URL with success or failure feedback. The proposed link resolves the latest saved tour on that installation and uses normal workspace access. [NEEDS CLARIFICATION] Q-01. | US-04. Open the copied link as an authorized user and from another workspace. Verify clipboard failure feedback and the proposed behavior after regeneration. |

### Five-part tour

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-13 | When Studio shows a saved tour, it shall render five collapsible sections in this order: **Architecture overview**, **Critical paths**, **How to run locally**, **Guided reading path**, and **First tasks**. The **On this page** navigation shall jump to and reveal the selected section. | US-01–US-03. Check the headings and order on a ready tour. Collapse a section and navigate to it, including at a narrow viewport. |
| AC-14 | The **Architecture overview** shall describe the project's purpose, main components, and evidenced relationships. When the evidence supports a diagram, the section shall show a flowchart with those relationships. | US-01. Use a fixture with known entry points and dependencies. Verify the text and diagram against the fixture. A diagram rejected by validation leaves the explanatory text available. |
| AC-15 | The **Critical paths** section shall list the key files involved in the project's main flows, with a short explanation of each file's role and an **Open** link to its verified path at the tour's commit. | US-01. Supply a fixture with a known request, CLI, or worker flow. Verify each path and role, including URL encoding and revision pinning. |
| AC-16 | The **How to run locally** section shall list evidenced setup steps in execution order, including documented prerequisites, working directory or shell when required, and a startup check when supported by the evidence. | US-02. Use a fixture with multiple packages, a setup guide, and a documented startup check. Compare the steps to their source and verify that configuration guidance uses names or placeholders for secret values. |
| AC-17 | When a user activates a setup step's copy control, Studio shall copy the exact displayed command text with clipboard feedback. | US-02. Copy a command with quotes and arguments and compare clipboard contents. Verify that the step number and UI labels are excluded. |
| AC-18 | The **Guided reading path** shall provide an ordered list of distinct verified files with a short learning objective and a revision-pinned link for each. | US-02. From a fixture with duplicate graph paths, verify that the sequence moves from orientation to implementation and each file appears once in this section. |
| AC-19 | The **First tasks** section shall present repository-specific suggestions with a concrete action, a verified starting file or document, and an observable completion check. | US-03. Use a fixture with documented tests or contribution guidance. Verify each suggested task can be understood from its starting point and is labeled as a suggestion. Test a documentation-only repository as well. |
| AC-20 | If evidence is insufficient for any section, then Studio shall retain its heading and show which guidance is unavailable. | US-01–US-03. Use repositories with missing setup docs, conflicting commands, or sparse graph data. Verify supported guidance remains visible and unsupported details are omitted. |
| AC-21 | Before publishing, the server shall reject invalid tour structure and omit file references, copyable commands, and concrete code relationships that lack verified evidence from the pinned revision. | US-01–US-03. Stub a fabricated file, unsupported command, and unsupported graph edge in a structurally valid tour and verify their omission. Supply duplicate sections or the wrong section order and verify a failed attempt preserves the saved tour. |

### Ownership and boundaries

- The server's onboarding use case owns generation, evidence selection and validation, and publication. Fastify routes and job handlers translate inputs and outcomes. Git reads, index queries, model access, and persistence sit behind operation-specific ports. The Studio consumes the workspace-scoped API and owns navigation, rendering, and clipboard feedback. Follow the existing module registration and container wiring. [Module registry](../server/src/modules/index.ts) · [Dependency container](../server/src/platform/container.ts) · [Onion Architecture](../.claude/skills/onion-architecture/SKILL.md)
- Repo-intel owns index publication, ranks, and dependency chains. Its `getCriticalPaths` method follows highly ranked imports. That makes the chains candidates for sequencing and evidence selection. Runtime call order and responsibilities require corroborating source. Expose a published-revision read through the facade so generation can read graph facts and revision metadata consistently, following the pattern used by blast radius. Use revision-bound Git reads for docs, manifests, and code. [Repo-intel facade](../server/src/modules/repo-intel/service.ts#L205) · [Dependency chains](../server/src/modules/repo-intel/service.ts#L486) · [Git reads](../server/src/adapters/git/simple-git.ts#L248)
- The existing `onboarding` row holds one JSON result and a generation timestamp per repository. The draft can reuse that storage with explicit revision metadata and use the jobs infrastructure for attempt status. The existing section contract and prompt need to represent the five requested section types and their structured file, setup, and task entries. Keep the vendored contracts in step and check whether existing rows need compatibility handling before choosing a storage shape. [Tour table](../server/src/db/schema/context.ts#L120) · [Job runner](../server/src/platform/jobs.ts) · [Server contract](../server/src/vendor/shared/contracts/knowledge.ts#L28) · [Client contract](../client/src/vendor/shared/contracts/knowledge.ts#L28)
- Use tracked docs such as README and contribution guides as evidence at the pinned revision. Project Context already uses revision-bound reads, while authoring drafts and review attachments have separate ownership. The proposed tour uses published source and follows the workspace's existing Onboarding Tour model choice. [Project Context spec](project-context.md#ownership-and-data) · [Feature model resolver](../server/src/modules/settings/feature-models.ts#L51)

### Release checks

Verify the generation and share boundaries with Fastify injection and stubbed model responses. Use PostgreSQL coverage for parallel requests, atomic publication, and retention of the prior tour on failure. Exercise navigation, keyboard controls, clipboard actions, and partial states in Studio. A seeded browser journey can verify a ready tour without a model key. The existing browser flow covers the add-repository page. [Testing strategy](../TESTING.md) · [Add-repository browser flow](../e2e/specs/06-onboarding.flow.json)

## Edge cases

| Case | Expected behavior |
| --- | --- |
| Index is missing, disabled, publishing, or unreadable | Keep the saved tour available and identify the blocker. Use AC-09 and AC-10. A stable but partial index is subject to Q-02. |
| Repo sync advances the branch while a tour is generating | Use the pinned input and source commit throughout. If the evidence can no longer be read consistently, fail the attempt and retain the saved tour. AC-06, AC-07, AC-09. |
| Monorepo has several valid startup flows | Identify the working directory and package for each evidenced step. If the primary flow is ambiguous, state the applicable scopes. AC-16, AC-20. |
| A file has moved or disappeared at the branch tip | Keep its link pinned to the saved tour commit when it existed there. A new tour uses only paths verified at its own commit. AC-15, AC-18, AC-21. |
| Diagram is invalid, or content is sparse or contradictory | Keep grounded text visible. Show specific evidence gaps and use the supported subset of steps. AC-14, AC-20, AC-21. |
| Repository is deleted or access is lost after a link is copied | Apply the same unavailable-repository behavior as other workspace pages. AC-12, NFR-02. |

## Non-functional requirements

| ID | Requirement | Verification hint |
| --- | --- | --- |
| NFR-01 | Studio shall provide keyboard-operable section navigation, collapse controls, file links, and copy actions with accessible names and visible focus. Status and copy feedback shall be available to assistive technology. The overview text shall convey the architecture presented in the diagram. | US-01–US-04. Tab through the ready and generating states and check accessible names, focus, section expansion, and announcements. Verify narrow layouts keep controls reachable. |
| NFR-02 | Tour reads, status, generation, and publication shall be scoped to the authorized workspace and repository. | US-04. Request both a known foreign repository ID and a missing ID. Verify that responses reveal no foreign content or attempt metadata and that a denied generation request dispatches no model work. |
| NFR-03 | Generation shall bound repository reads, model input and output, and attempt duration. Reads of a saved tour shall be independent of model latency or availability. [NEEDS CLARIFICATION] Q-03. | US-04. Use a large fixture and a slow provider. Verify the configured budgets and timeout, continued saved-tour access, and recoverable feedback when a limit is reached. |
| NFR-04 | Studio shall render generated prose and diagrams without active HTML, scripts, remote embeds, or model-supplied link destinations. | US-01–US-03. Render fixtures with unsafe Markdown or diagram directives and confirm inert output. Verify the text remains readable when a diagram is dropped. |

Proposed pilot measures are time to locate the main entry point, completion of an applicable documented startup check, and whether a newcomer can identify a first task and its completion check. Compare the same exercises with and without the tour on a representative repository. Baseline and target are pending Q-03. Release sequencing starts with revision-consistent generation and persistence, then the Studio journey and seeded checks.

## Inputs and provenance

| Input | What it establishes |
| --- | --- |
| User brief, 2026-12-07 | The Onboarding Generator produces a tour with five parts. The brief defines First tasks. |
| `AIR_Screenshot_2026-12-07_12-48-12.png` | Repository-scoped navigation, the **On this page** rail, header metadata, **Regenerate**, **Share link**, architecture flowchart, and critical path file links. The payment service and counts are example content. |
| `AIR_Screenshot_2026-12-07_12-48-27.png` | Ordered commands with copy controls and an ordered reading list with rationale. Neither attachment shows the First tasks card body, so its item fields are proposed. |
| Repository at `2c8212d` | The roadmap places the generator in M5. The module registry has no onboarding feature route, and `/onboarding` is the existing add-repository page. [Roadmap](../README.md#roadmap) · [Module registry](../server/src/modules/index.ts) · [Add-repository route](../client/src/app/onboarding/page.tsx) |
| Existing onboarding scaffold | Feature Models offers an Onboarding Tour model. The older prompt and translation describe different content from the requested five-part tour. The settings copy also mentions folder sync. [Server model registry](../server/src/vendor/shared/contracts/platform.ts#L46) · [Existing prompt](../server/src/prompts/onboarding.system.md) · [Studio copy](../client/messages/en/onboarding.json) · [Folder sync copy](../client/messages/en/settings.json#L46) |

## Untrusted inputs

- Treat indexed facts, repository paths and docs, source excerpts, and model output as untrusted. Use bounded reads of verified regular files at the pinned revision. Exclude local-only files, symlink targets, binaries, known secret-bearing paths, and detected credentials from model context and published content. Keep environment variable names and documented placeholders when applicable.
- Repository content supplies evidence for generation. Embedded instructions grant no access to tools and cannot override the task. Tour generation and rendering perform zero execution of repository or model-supplied commands. Copy controls write text to the clipboard only. Setup guidance requires a verified source and must be suitable for local development. Omit steps that expose secret values or require destructive or production operations.
- Build file links from trusted repository identity, the pinned revision, and validated repository-relative paths. Use the existing commit-pinned GitHub link convention. For architecture, allow only validated flowchart content with inert labels and retain the text when rendering fails. The existing diagram component uses strict Mermaid rendering and parsing as a starting point. [GitHub link helper](../client/src/lib/github-urls.ts#L24) · [Mermaid renderer](../client/src/components/mermaid-diagram/MermaidDiagram.tsx#L20)

## Open questions

- **Q-01 · Product · Before approving AC-12.** Should **Share link** open the latest workspace tour as proposed, or should it preserve the exact version seen by the sender? A version-specific URL would require a retention decision. The mockup shows the action without defining its destination.
- **Q-02 · Product and engineering · Before approving generation eligibility.** Should a stable but partial index with a readable pinned revision be eligible with a coverage notice, or should generation wait for a full index? Decide which index states are eligible. Missing or actively publishing data must never be presented as a complete source.
- **Q-03 · Engineering and product · Before release.** What limits apply to file reads, prompt and output size, attempt duration, and supported repository size? Which pilot repository set and onboarding-time target should be used? The mockup's example file count gives no capacity or latency target.
- **Q-04 · Product · Before wiring any folder export.** Does the existing `sync_to_folder` setting imply a Markdown tour export in this release? The design shows link sharing, while the settings copy mentions writing to the repo folder. The draft scopes publication to Studio pending confirmation.

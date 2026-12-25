# Spec: Export an agent to CI
Spec ID: SPEC-08
Status: approved

## Problem and user

A repository maintainer who configures a DevDigest review agent needs to run that agent on pull requests in the repository's own CI. They need to inspect the files before installation, control how findings affect the check, and trace a reported result back to its Actions job.

## Goals / Non-goals

- G1. Export and install a reviewable GitHub Actions bundle through a PR or ZIP.
- G2. Let maintainers manage agent CI settings and see installation status, workflow version, and history.
- G3. Show verified CI runs in Studio with a direct link to the producing job.
- Worktree B owns the CI engine and routes and the two Studio surfaces, Agent CI with its N12 wizard and CI Runs (N13). Multi-run and the PR feed are outside this worktree.
- GitHub Actions is the primary destination. CircleCI, Jenkins, and Generic CLI are omitted until real generators exist.
- The first release supports one active agent per repository and same-repository PRs targeting the default branch. Forks, scheduled or push-based result import, and memory implementation are deferred.
- CI export requires the Studio agent to use OpenRouter, preserving its saved model and review configuration. The generated workflow requires the OPENROUTER_API_KEY Actions secret.
- Reuse the existing runner, agent settings, and GitHub adapter where they meet these requirements. Use one export builder for Preview, ZIP, and PR installation, and one verified import flow.

## User stories

- US-01 (G1). As a maintainer, I want to preview, configure, and install the agent bundle so I can review exactly what will run.
- US-02 (G2). As an agent owner, I want to see installation history and update the gate so I can manage how the agent participates in CI.
- US-03 (G3). As a maintainer, I want to inspect verified run outcomes and open the producing job so I can investigate findings or CI behavior.

## Acceptance criteria (EARS)

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-CI-01 | The Agent CI tab shall display the dark installations panel with repository, status, workflow version, and installation history. | US-02, Agent CI mockup. Render populated data with multiple history entries. |
| AC-CI-02 | When the maintainer selects **Add to CI**, Studio shall open the Target step of the Target → Preview → Configure → Install wizard. | US-01, N12. Navigate the four steps in order. |
| AC-CI-03 | The Agent CI tab shall expose a **Fail CI on** selector using the shared gate values. | US-02, contract. Save a setting and reopen the tab to check persistence. |
| AC-CI-04 | When the maintainer selects **Update CI config** for an installation, Studio shall open its configuration flow with the repository and current settings populated. | US-02, Agent CI mockup. Open an existing installation and inspect its settings. |
| AC-CI-05 | The Target step shall show a GitHub Actions destination card and omit destinations without working generators. | US-01, N12 and brief. Inspect choices in a clean wizard. |
| AC-CI-06 | When Preview opens, Studio shall show the generated file list beside the selected file's contents, including the agent manifest, selected skills, memory file, workflow, and bundled runner. | US-01, N12 and runner contract. Select files in an export containing two skills. |
| AC-CI-07 | When a lab agent is exported, the CI engine shall emit an empty `.devdigest/memory.jsonl`. | US-01, Q-05. Compare the zero-byte file in Preview, ZIP, and PR payload. |
| AC-CI-08 | When the maintainer edits `.github/workflows/devdigest-review.yml`, the export flow shall preserve the edit in the accepted bundle if it passes workflow validation and any Configure conflict is resolved. | US-01, Q-04. Compare the accepted Preview with both payloads after a valid edit. |
| AC-CI-09 | The Configure step shall default the `pull_request` activity types to `opened` and `synchronize` and offer `reopened` as an opt-in. | US-01, N12 and brief. Compare the initial and changed YAML. |
| AC-CI-10 | The Configure step shall show the required runtime secret references and setup guidance. | US-01, N12 and runner README. Inspect the instructions and exported workflow for references. |
| AC-CI-11 | The Configure step shall offer formal GitHub review as the recommended report mode, PR comment, and exit-code-only. | US-01, brief and runner contract. Exercise each generated mode and inspect its GitHub side effects and exit code. |
| AC-CI-12 | The Configure step shall explain that merge blocking requires both a matching **Fail CI on** policy and the workflow check configured as a required status check. | US-01, N12 and brief. Inspect the note with a gate selected. |
| AC-CI-13 | When a completed run meets the exported **Fail CI on** policy, the CI job shall fail according to the runner's deterministic gate. | US-01 and US-02, runner tests. Compare completed results on both sides of the selected threshold, including exit-code-only mode. |
| AC-CI-14 | The Install step shall present choice cards for **Open a PR with these files** and ZIP download. | US-01, N12. Inspect both available paths after configuration. |
| AC-CI-15 | When a maintainer requests PR installation, the CI engine shall publish the accepted bundle in one atomic commit on `devdigest/ci`. | US-01, brief. Inspect the commit tree and refs after publishing. All intended files must be in one commit. The base and main refs must remain unchanged. |
| AC-CI-16 | When an install commit is available, the CI engine shall return the link to its existing open PR or open a PR from `devdigest/ci` to the repository's default branch. | US-01, Q-07. Verify head, base, and link on initial install and retry, including after a failed PR creation. |
| AC-CI-17 | When a maintainer chooses ZIP download, the CI engine shall return the accepted bundle as a ZIP with repository-relative paths. | US-01, brief. Extract and compare file contents with those accepted in the wizard. |
| AC-CI-18 | The generated workflow shall invoke the self-contained bundled runner directly with `node .devdigest/runner/index.js`. | US-01, runner README and brief. Inspect YAML and execute in a clean fixture without DevDigest packages. Verify the unpublished `devdigest/review-action@v1` mockup reference is absent. |
| AC-CI-19 | When a maintainer selects **Refresh**, the CI engine shall retrieve Actions artifacts server-side with authenticated GitHub access and persist each verified result once in `agent_runs` with `source = 'ci'`. | US-03, Q-01 and run persistence. Refresh twice with a verified fixture and inspect the single stored row after reload. |
| AC-CI-20 | If a result cannot be bound to the verified installation, repository, workflow, producing job, and run attempt, then the CI engine shall reject it before CI run persistence. | US-03, Q-01. Refresh with fixtures missing provenance or mismatching each binding and inspect storage. |
| AC-CI-21 | When verified runs are available, CI Runs shall show each run's repository, PR, agent, verdict, findings count, cost, duration, and direct Actions job link. | US-03, N13 and brief. Render a persisted run and follow its link to the specific job. |
| AC-CI-22 | While there are no verified runs for the workspace, CI Runs shall display its empty state. | US-03, N13. Load a workspace without verified records. |
| AC-CI-23 | If installation fails, then Studio shall identify the failed operation and whether a PR was created. | US-01, install boundary. Simulate a rejected commit and a failed PR request after commit creation. |
| AC-CI-24 | While a PR originates in the same repository and targets the default branch, the workflow shall load runner code and configuration from the verified PR base commit and retrieve the PR diff through the GitHub API. | US-01, Q-02. Change the runner and configuration in the PR head and verify that the executing files come from the base SHA. Compare the reviewed diff with the API response. |
| AC-CI-25 | If a PR originates in a fork, targets another branch, or comes from the installation branch, then the workflow shall skip review execution. | US-01, Q-02. Exercise each unsupported origin or target and confirm the runner is skipped. |
| AC-CI-26 | The CI engine shall allow one active agent per repository, with Installed status established by verifying the export on the default branch. | US-02, Q-03. Attempt competing installations for different agents and verify that only the export verified on the default branch can be active. |
| AC-CI-27 | While an export awaits default-branch verification, the Agent CI tab shall show **ZIP Downloaded** as unverified for a download and **PR open** for an open installation PR. | US-02, Q-03. Inspect both delivery paths before and after verification. |
| AC-CI-28 | If edited YAML fails validation of trusted checkout, runner execution, result collection, or check identity, then the export flow shall block acceptance and identify the failing requirement. | US-01, Q-04. Break each control independently and attempt both export paths. |
| AC-CI-29 | If Configure conflicts with a manual YAML edit, then Studio shall show the conflict and require the maintainer to explicitly regenerate the YAML or resolve the conflict before export. | US-01, Q-04. Change a wizard setting that overlaps an edit and exercise both recovery choices. |
| AC-CI-30 | The CI Runs view shall show runs newest first, 25 per page, with a dash for unavailable cost or duration. | US-03, Q-06. Load 26 runs with distinct timestamps and missing values, then inspect both pages. |
| AC-CI-31 | If Refresh fails, then CI Runs shall show the error while retaining the rows already displayed. | US-03, Q-06. Fail Refresh after loading a populated page. |
| AC-CI-32 | If the install branch contains unrelated changes or a concurrent update conflicts, then the export flow shall report the conflict, preserve the branch, and keep ZIP download available. | US-01, Q-07. Exercise both conflict cases and compare the branch before and after the request. |

## Edge cases

- GitHub rejects repository access or workflow write permission. Surface the failure and preserve the existing installation state. AC-CI-15, AC-CI-23 and AC-CI-26.
- An open PR for the same export is reused. If the commit exists and PR creation failed, retry PR creation from that commit. Report unrelated branch content or concurrent update conflicts and retain ZIP download. AC-CI-16, AC-CI-32 and NFR-CI-02.
- A run fails before review completion. The runner contract returns an error without fabricating a result. Inspect the failed job when no result artifact exists. AC-CI-19 and Q-01.
- Result delivery is repeated, incomplete, expired, or associated with a different repository. Preserve verified history and reject unverifiable records. AC-CI-20 and NFR-CI-02.
- Missing cost or duration displays as a dash. Long histories paginate, and Refresh errors preserve visible rows. AC-CI-30 and AC-CI-31.

## Non-functional requirements

- **NFR-CI-01 (US-01–US-03, mockups).** Studio shall support keyboard operation of wizard navigation, file selection, workflow editing, report controls, and job links, with visible focus and accessible labels. Verify by completing a keyboard-only flow and inspecting accessible names in both surfaces.
- **NFR-CI-02 (US-01 and US-03, Q-01 and Q-07).** The CI engine shall preserve installed and persisted state under retry and concurrent delivery, including a single run record for repeated delivery of the same verified result. Verify with overlapping requests and injected failures around GitHub and database writes.
- **NFR-CI-03 (US-01–US-03, server auth and runner contracts).** The CI engine shall enforce workspace and repository authorization and keep credential values out of generated files, artifacts, logs, and GitHub review output. Verify cross-workspace denial and scan output using dummy secret values.
- **NFR-CI-04 (US-03, N13 and Q-06).** Measure CI Runs page load time and verified ingestion latency before setting targets. Record the history sizes and number of artifacts processed during Refresh with the measurements.

## Inputs and provenance

- The original brief establishes Worktree B ownership and the design context. The follow-up approval establishes the first-release decisions Q-01 through Q-07. The five parent-conversation mockups are represented here by the supplied descriptions. The original images were unavailable in this session. [Standalone design, N12 and N13](../docs/DevDigest%20Design%20%28standalone%29.html)
- The existing runner documents bundle paths, environment, modes, exit codes, and grounding. Its insights reference earlier runner checks AC-20–AC-26 and AC-36. This spec uses AC-CI identifiers because the originating criteria text was unavailable. [Runner README](../agent-runner/README.md) · [Runner insights](../agent-runner/insights/INSIGHTS.md) · [Runner tests](../agent-runner/src/run.test.ts)
- Current shared contracts define the manifest, export inputs, and CI result artifact. Existing agent service accepts `ci_fail_on` and the reviews module owns run persistence today. Confirm both vendored contract copies and the runner consumer when changing shapes. [Contracts](../server/src/vendor/shared/contracts/eval-ci.ts) · [Agents service](../server/src/modules/agents/service.ts) · [Run persistence](../server/src/modules/reviews/repository/run.repo.ts) · [Cross-package insights](../insights.md)
- CI application policy owns bundle generation, installation coordination, and ingestion verification. Fastify routes supply validated actor and workspace context. The use cases depend on ports for GitHub and persistence, with adapters wired at composition. The runner produces review outcomes through reviewer-core, the verified ingestion boundary persists the CI projection, and the two Studio surfaces consume scoped API responses. [Architecture](../README.md#architecture) · [Server guide](../server/AGENTS.md) · [Onion architecture](../.claude/skills/onion-architecture/SKILL.md)

## Untrusted inputs

- Repository, branch, agent, and installation identifiers enter through the CI routes. Resolve them within the authenticated workspace and enforce the actor's repository permissions at publish and read boundaries.
- Workflow edits and exported skill content cross into repository files. Validate paths and reject traversal. Validate the final YAML before either export path. Require checkout of the trusted PR base commit for runner code and configuration, direct bundled runner execution, result artifact collection, and the expected check identity. Keep credentials isolated from PR content and keep PR head files out of execution. AC-CI-08, AC-CI-18, AC-CI-24, AC-CI-25 and AC-CI-28.
- PR text, diffs, and model output enter the runner. Preserve the established prompt wrapping and grounding controls and derive the gate from grounded findings.
- Treat artifact contents as untrusted. On explicit Refresh, use authenticated GitHub metadata to verify the repository, workflow, producing job, and run attempt, and bind them to the verified installation and its agent. Verify the artifact's PR and identity claims against that evidence, reject missing or mismatched provenance before persistence, and derive the job link from verified GitHub metadata. Deduplicate repeated retrieval of the same verified result. AC-CI-19 through AC-CI-21 and NFR-CI-02.

## Open questions

None identified for the first release. Approved decisions are recorded below under their original IDs.

- **Q-01 (approved).** Explicit Refresh retrieves artifacts server-side with authenticated GitHub access. Verify installation, repository, workflow, job, and attempt binding, and deduplicate verified results. AC-CI-19, AC-CI-20 and NFR-CI-02.
- **Q-02 (approved).** Support same-repository PRs targeting the default branch. Use the trusted PR base commit for code and configuration and the GitHub API for the diff. Forks are deferred. AC-CI-24 and AC-CI-25.
- **Q-03 (approved).** One active agent per repository. ZIP Downloaded is unverified, PR open indicates an open installation PR awaiting verification, and Installed requires verification of the export on the default branch. AC-CI-26 and AC-CI-27.
- **Q-04 (approved).** Preserve editable YAML and validate checkout, execution, collection, and check identity. Show Configure conflicts and allow explicit regeneration or resolution. AC-CI-08, AC-CI-28 and AC-CI-29.
- **Q-05 (approved).** This worktree exports empty lab memory. A future real assignment will snapshot explicitly approved repository-scoped lessons and expose that snapshot in Preview once the source and runner consumption are established. Raw PR comments, traces, and credentials are excluded. The memory source and consumer are deferred. AC-CI-06 and AC-CI-07.
- **Q-06 (approved).** Show newest runs first, 25 per page, use a dash for unavailable cost or duration, and preserve displayed rows if Refresh fails. Measure before setting latency targets. AC-CI-30, AC-CI-31 and NFR-CI-04.
- **Q-07 (approved).** Reuse an open PR for the same export and retry a missing PR from the existing commit. Report unrelated branch or concurrent update conflicts and keep ZIP download available. AC-CI-16, AC-CI-23 and AC-CI-32.

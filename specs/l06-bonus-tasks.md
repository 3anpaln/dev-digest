# Spec: L06 eval and command hook bonus tasks

Spec ID: SPEC-06

Status: draft

## Problem and user

A DevDigest maintainer needs to show that a rule from an L02 skill changes review behavior, capture incidents from outside existing findings, and see whether eval quality changes over time. The studio already accepts manually authored skill cases, but it asks maintainers to transcribe a path and line numbers from the diff. Run history has the ingredients for trends, but different case selections can make a change in score misleading. Separately, developers want their coding agent to stop a push when a predefined test check fails.

## Goals / Non-goals

- **G1. Measure the contribution of one L02 rule.** Add three or four real-world cases to the development harness and record a green, regressed, and restored series.
- **G2. Capture missed review cases.** Turn the existing manual case form into a diff-backed file and range selector for skill-owned datasets.
- **G3. Read review quality over time.** Chart completed runs for a dataset owner, with context for interpreting each point and an explicit warning across incompatible datasets.
- **G4. Enforce a test gate in an agent session.** Use a command hook to block pushes when verification fails and document an observed incident after trying it across several sessions.

The product work covers one existing dataset owner at a time. The development skill trial reports independently of product run history. The hook's enforcement scope is the configured agent host and its controlled command surfaces. Organization-wide push policies, automatic PR imports into the Case Editor, and Studio batch-repeat controls are outside this draft.

## User stories

| ID | Story |
| --- | --- |
| US-01 | As a skill maintainer, I want evidence that removing one rule makes a reviewer miss a real defect the restored rule catches. |
| US-02 | As a reviewer, I want to paste a diff from another PR and select the expected location so I can add a case even when the reviewer produced no finding. |
| US-03 | As a maintainer, I want to see recall, precision, and grounding over time with enough run context to recognize dataset changes. |
| US-04 | As a developer, I want a failed check to stop an agent push before it runs and explain the next action without exposing secrets. |

## Acceptance criteria (EARS)

### Evaluate an L02 skill · G1 / US-01

Proposed subject is a saved L02 conventions skill from a known repository and branch. Use a repository-specific rule with actual review examples. For DevDigest, a candidate is the rule that a GitHub PR number from a browser route must resolve to the internal PR ID before calling PR endpoints. Use that example only if it is present in the chosen L02 snapshot. [L02 skill provenance](conventions-extractor.md#create-a-skill) · [Example rule](../client/AGENTS.md) · [Existing route](../client/src/app/repos/%5BrepoId%5D/pulls/%5Bnumber%5D/page.tsx#L38)

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-01 | The development eval suite shall include three or four real-world cases under `evals/skills/<skill>/`, with a source reference and a documented expected outcome per case. | Inspect versioned, sanitized fixtures. Include a clear violation, a realistic variation on the same rule, a compliant lookalike, and, if supported by the snapshot, a control for another retained rule. |
| AC-02 | When the reviewer returns output, the harness shall apply mechanical checks to output shape and observable expectations, including file and line grounding and the presence or absence of findings. | Feed valid and invalid outputs to the grader offline. Check that a same-location finding about the wrong issue cannot earn semantic credit on a case that needs it. |
| AC-03 | When a mechanically valid case still requires a judgment about meaning, the harness shall ask the LLM judge only for that judgment. | Stub the judge to verify it is skipped for failed mechanical checks and for mechanically decidable cases. A semantic rubric can check whether the explanation identifies the rule violation and its consequence. |
| AC-04 | When the experiment completes, its report shall show full-skill, one-rule-removed, and restored results from repeated fresh trials with the same fixtures, reviewer model, judge model, scoring rules, and run settings. | Proposed first batch is five fresh suite runs per condition. Record per-case trial counts and pass rates, the effective skill body or its digest plus exact diff, and repeat/delta run IDs. Report provider or judge errors separately. |
| AC-05 | When the report claims successful restoration, it shall show the rule-sensitive cases regressed under removal, passed again under restoration, and the restored suite met the original green criteria. | Pre-register the success criterion. Proposed first-batch criterion is a passing suite in each full and restored trial, with at least one target case failing in a majority of valid removal trials and the control remaining green. If the signal is weak, report it and refine fixtures in a separately labeled experiment. |

### Case Editor · G2 / US-02

The existing entry point is **Skills Lab → Skills → Evals → New case**. The API already stores a frozen input and checks workspace access, ownership, and overlap with a new-side hunk. This slice adds a diff-derived selection and preview to that flow. [Case form](../client/src/components/evals/EvalCaseEditor.tsx) · [Case service](../server/src/modules/evals/cases.ts)

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-06 | When a maintainer pastes a valid unified diff, the editor shall offer the reviewable file paths present in that diff. | Component and API checks with a multi-file diff, a rename, and a deleted-only file. Select using the server parser's canonical path and new-side semantics. |
| AC-07 | When a maintainer chooses a location-based expectation and a file, the editor shall let them select and preview an inclusive new-side line range from that file. | Exercise single-line and multi-line selection with keyboard and pointer. Replacing the diff or choosing another file clears a location that is no longer valid. |
| AC-08 | When a maintainer saves a valid manual case, the eval service shall persist the pasted diff and expectation for the selected skill without requiring a source finding or imported PR. | Seed a linked reviewer. Create the case using an external fixture, reload, start an eligible run, and inspect its saved input and outcome. Exercise `must_find`, `must_not_flag`, and `clean`, with the latter requiring no file or range. Preserve the existing draft confirmation rules. |
| AC-09 | If the diff is invalid or the location cannot be scored, then the editor shall show a recoverable validation error and retain the entered text. | Test malformed and oversized input, absent paths, reversed ranges, and stale preview responses. Direct save requests remain subject to server validation. |

### Trends · G3 / US-03

Use the owner-specific run history in the existing Evals view. A run is one saved product execution. The proposed tooltip label is **Trials (scored inputs)**, using the completed run's distinct frozen input count. Several cases may share one input, while retries and chunk calls belong to provider attempts. [Run summary](../server/src/vendor/shared/contracts/eval-pipeline.ts) · [Input grouping and version hash](../server/src/modules/evals/run-plan.ts#L37) · [Worker loop](../server/src/modules/evals/worker.ts#L135)

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-10 | When an owner has completed runs, the trends view shall plot the saved recall, precision, and grounding pass rate in chronological order on a 0–100% scale. | Component check with out-of-order timestamps, a failed run, zero, and null. Show zero at the baseline and leave a gap for a missing metric. The existing history retains failed and active runs. |
| AC-11 | When a user focuses or hovers a run, the trends view shall show its effective model, prompt version, dataset version, recorded cost, and trial count. | Exercise focus and hover with available, partial, missing, and zero cost. Include execution reviewer for skill histories that use more than one reviewer. Link to existing run detail from the associated accessible run row. |
| AC-12 | If adjacent completed runs differ in dataset or scorer version, then the trends view shall break the line and show an explicit comparison warning at that boundary. | Test equal-sized but different case selections, revised expectations, a scorer-only change, and an A → B → A history. Keep each contiguous comparable segment separate. A model or prompt change alone remains visible in a comparable segment. |
| AC-13 | When the user loads older runs, the trends view shall include that history with the same ordering and compatibility rules. | Test a version boundary spanning two history pages. Make the loaded history scope visible alongside the existing **Load more runs** control. |

### Command hook · G4 / US-04

Use one deterministic gate with thin adapters for supported agent hosts. The developer enables the adapter for the host they use and chooses a named test profile in trusted local configuration. Each profile maps to a reviewed list of fixed checks. Hook registration and the host-specific deny response belong to the adapter, while check selection, execution, and status belong to the shared gate. Start with one adapter verified in real sessions. The lesson examples and first deployment host are open in Q-01. The initial profile and revision coverage are open in Q-02.

| ID | Acceptance criterion | Verification hint |
| --- | --- | --- |
| AC-14 | When a supported agent command requests a repository push, the command hook shall run a predefined test check for the revision being pushed before allowing the command to proceed. | Record a passing invocation against a disposable local remote. Demonstrate that an unrelated command retains its normal permissions. Test the command forms the selected host permits or restrict unsupported forms at the host boundary. |
| AC-15 | If the test check fails, times out, cannot start, or cannot be tied to the intended revision, then the command hook shall deny the push with a fixed actionable message. | Assert the host reports a deny and the disposable remote ref remains unchanged. Exercise both ordinary failure and infrastructure failure. |
| AC-16 | After several sessions using the hook, the developer shall record one actual block with the attempted action, failed check, and evidence that the push was prevented. | Proposed minimum is three sessions. Retain a sanitized decision and ref observation, plus the later passing outcome if available. Label a controlled failure as a rehearsal until a session produces the documented incident. |
| AC-17 | When a developer selects a supported test profile in trusted local configuration, the gate shall use that profile's predefined checks for the enabled host. | Verify two profile selections through the same adapter, and check that a missing or unknown profile returns a setup error and denies a covered push. |

## Edge cases

- **AC-01–05.** A rule repeated in supporting instructions can mask the ablation. Keep grader material and alternative copies of the rule outside the reviewer's context. Repeating an all-skill-off benchmark measures a different change.
- **AC-06–09.** Renames use the parsed destination path. Deleted-only input can support a clean case if accepted by the parser and scorer, but removed lines are unavailable for a new-side location expectation. Related saved cases retain their frozen diff, and edits continue to create revisions for future datasets.
- **AC-10–13.** A single run is a point. A completed run with an undefined metric retains its other values. Runs with the same number of cases can have different membership, input content, or revisions. Legacy cases without valid frozen evidence keep the existing read-only behavior.
- **AC-14–16.** Include working-tree changes that differ from the pushed revision in the gate's verification. Confirm how the host handles malformed input, compound commands, and alternate push entry points before claiming coverage of a command surface.

## Non-functional requirements

| ID | Requirement | Verification hint |
| --- | --- | --- |
| NFR-01 | The editor and trends view shall expose their selections, data, warnings, and errors to keyboard and assistive-technology users. | Verify labeled controls and focus recovery. Keep an accessible tabular equivalent for plot values and metadata and use text as well as color for boundaries. |
| NFR-02 | The editor shall apply the existing 512 KiB frozen-fixture limit and keep parsing off the keystroke path. | Preview on explicit action or after paste with bounded work. Exercise over-limit input at preview and save and confirm the server can reject it before model dispatch. |
| NFR-03 | The hook shall select only trusted, predefined executables and arguments and emit only fixed status messages to the agent. | Stub the subprocess and inject arbitrary command content, PR text, and a canary secret in child stdout and stderr. Inspect executed arguments and every hook response. |
| NFR-04 | Test execution for the hook shall use an isolated checkout of the intended revision, a minimal environment, and a finite timeout. | Verify a test job cannot access developer credentials or network services. Confirm no promotion of local environment variables, PR-controlled scripts, or remote text into hook configuration. Tune the timeout using the approved checks in Q-02. |

## Inputs and provenance

- User's four bonus-task briefs and attached **Skill Editor · Evals 4 / 7** screenshot. The screenshot anchors the skill-owned New case entry point and case-list context.
- Repository baseline `988454f`. The existing review-evals draft already covers manual entry and a guarded two-run comparison. The L06 product experiment varies a reviewer prompt. The development experiment in this draft varies an L02 skill rule. [Review agent regression suite](review-agent-evals.md) · [L06 product experiment](l06-eval-verification.md)
- The development harness loads local skill Markdown and references, supports content-only runs, and records repeat/delta evidence. The L02 skill is created as editable Studio Markdown from accepted conventions. [Artifact loader](../evals/src/artifacts/load.ts) · [Content task](../evals/src/tasks.ts) · [Eval runner](../evals/README.md) · [L02 provenance](devdigest-mcp.md#assumptions-and-dependencies)
- Command-hook deny formats documented by the candidate hosts are available for reference. The two lesson template examples were absent from the checked-out repository paths inspected for this draft. Native Git's client-side pre-push hook can be bypassed with `--no-verify`. Verify the lesson template and installed host before selecting the actual integration. [Codex hook reference](https://learn.chatgpt.com/docs/hooks) · [Claude Code hook reference](https://code.claude.com/docs/en/hooks) · [Git push reference](https://git-scm.com/docs/git-push#Documentation/git-push.txt---no-verify)

## Untrusted inputs

- **Case Editor and skill evals.** Treat diff contents, filenames, PR metadata, and model output as data. Keep preview requests workspace-scoped and bounded. Render diff text as text and reuse the existing server-side parser and save validation. Use sanitized fixtures, content-only reviewer and judge sessions, and mechanically validated output. Keep expected outcomes and judge instructions out of the reviewer's prompt.
- **Command hook.** Treat the pending tool input and child process output as untrusted. Match only supported push forms and use a fixed subprocess invocation with no shell evaluation or interpolation of input. Keep the active profile selection, hook registration, executable resolution, and reviewed profile definitions outside the tested change's control. The developer selects a profile by ID. Free-form commands, arguments, and working directories from tool input, PR text, or unreviewed configuration are rejected. Package test code can itself execute code, so a fixed test command still requires isolation from developer credentials and outbound services. Run checks on an explicitly defined revision within that boundary.

## Open questions

- **Q-01 [NEEDS CLARIFICATION] · First hook adapter.** Where are the two lesson template examples, and which installed host should supply the first real-session evidence? Choose that host for the first adapter. Further adapters can use the same gate.
- **Q-02 [NEEDS CLARIFICATION] · Gate coverage.** Which checks belong in the initial profiles, and should the first version cover only an explicit push of the checked-out branch's committed HEAD? Proposed workshop scope is one current-branch push form with fixed, offline tests and an isolated snapshot. Candidate profiles are `reviewer-core` and `quick`, with `quick` covering offline unit checks across the affected packages. Name the initial checks explicitly before enabling the hook.
- **Q-03 · L02 input.** Use a sanitized export of the user's saved L02 skill if available, or generate a reproducible L02 skill from a seeded repository and record its provenance. Select the rule after confirming it exists in that snapshot and has real PR examples.
- **Q-04 · Trial terminology.** The product currently records distinct inputs per run. If “trials” means independent repeats of the entire dataset within one run, that needs new execution and persistence behavior. The first version proposes the explicit scored-input label from AC-11.

## Implementation sequence

The editor and chart can be implemented independently because the run history already includes versioned snapshots. The hook can begin once the template, host, and test scope are known.

| Order | Work item | Completion evidence |
| --- | --- | --- |
| 1 | **Skill eval experiment.** Freeze the L02 Markdown with its provenance and put the cases under `evals/skills/<skill>/`. Use the existing content runtime and record flow. Add a suite-local bridge for the explicitly selected skill body if needed because the default loader reads `.claude/skills`. Keep the removal isolated to an experiment copy. Run the suite with `pnpm run eval:repeat skills/<skill> -n 5 --label <phase>` from `evals/` for full, removed, and restored conditions. Compare full → removed and removed → restored with `pnpm run eval:delta <before> <after>`. | Grounded fixtures, grader checks, effective skill diff, and reproducible trial results. Record the configured backend and both models. Check CI selection for the suite and record the local run IDs if the suite is absent from CI. |
| 2 | **Case Editor.** Add a bounded preview operation under the eval routes that calls the existing parser through the case service and returns file and line metadata. Keep request validation at the route and workspace authorization in the service boundary. Update the Studio modal through existing query and mutation infrastructure. If adding a shared response contract, update both vendored copies and the parity check. | Focused parser/route and component checks plus the existing seeded skill-eval browser flow. Save validation remains authoritative. |
| 3 | **Trends.** Use the paginated summaries consumed by `EvalPanel` and the installed chart library. Keep missing values and version boundaries in the chart's data model. The shared chart's current zero fallback would hide missing metrics, so use an eval-specific chart for these points and tooltips. Reuse metric and cost formatting from the run views and add keyboard access to the associated table. | Deterministic component checks for gaps, mismatches, tooltip data, and pagination. The existing run summary supplies the proposed tooltip fields. [Shared chart](../client/src/vendor/ui/charts/LineChart.tsx#L35) |
| 4 | **Push gate.** Review both template examples, settle Q-01 and Q-02, and define the accepted local configuration keys and profile IDs. Implement the shared handler and the first host adapter, preserving the host's native deny response. Prove the behavior against a disposable remote and start session use once the checks pass. | Profile selection and rejection checks, handler checks for pass, deny, timeout and output handling, host integration proof, and the sanitized session incident record. |

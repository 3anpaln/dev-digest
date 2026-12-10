---
name: implement
description: Execute an approved DevDigest Development Plan through implementation, architecture review, revisions, and final verification.
argument-hint: "[approved plan: reference or text] [mode: single-agent or multi-agent]"
---

# Implement

Run this workflow in the main conversation. Read the repository's `AGENTS.md` and [implementer guidance](../../../docs/development-agents.md#implementer).

## 1. Load the approved plan

- Use the approved Development Plan and selected execution mode from the conversation or invocation. Accept the plan inline, by path, or as an attachment. Carry forward the original request and any applicable spec revision, supplemental requirements, design assets, and approved deviations.
- Ask for the missing plan, approval, or execution mode before editing. If an input conflicts with the approved plan or an essential source is inaccessible, ask for the specific decision or source needed to proceed.

## 2. Implement and check the candidate

- Record the starting repository state so reviews can distinguish the feature's changes from existing edits. In single-agent mode, execute the plan and verification in the main conversation. In multi-agent mode, use the repository roles with the approved plan and scoped assignments. Follow the role and host permission guidance. Give each worker its requirements, skill paths, dependencies, and owned files.
- The implementer for each slice owns its planned test edits and focused checks. When the approved multi-agent plan explicitly assigns a test slice to the [Test Writer](../../../docs/development-agents.md#test-writer), give that agent sole ownership of the assigned test paths and focused checks. The orchestrator owns checks on the integrated candidate.
- Integrate the work and run the planned checks against the resulting candidate. Keep the base and identify the candidate by commit or working-tree snapshot. For a design-driven change, include observations of the rendered states and interactions named in the plan.

## 3. Review, revise, and review again

- Run an [Architecture Review](../../../docs/development-agents.md#architecture-reviewer) on the integrated candidate against its stated base. Give the reviewer the plan, candidate diff, affected boundaries, and actual check evidence. In single-agent mode, do a distinct static review pass using the same criteria.
- Run the dedicated [Security Reviewer](../../../docs/development-agents.md#security-reviewer) only at the user's explicit request. Implementers run the focused security checks applicable to their changes.
- Track each architecture finding with an ID, cited rule and affected files, required action, and disposition. Apply in-scope fixes to the candidate. If a fix changes approved behavior, scope, contract, or architectural ownership, report the finding and ask for an approved plan revision or explicit deviation before making the affected change.
- After fixes, rerun affected checks and repeat Architecture Review on the revised diff. Give the reviewer the prior findings, fix evidence, and revised candidate so they can confirm each resolution and identify regressions. Revisit any other specialist review affected by the changes. Reinvoke the Security Reviewer only when the user's request covers a follow-up.
- Repeat until the current review confirms each blocker is resolved or the user has approved its deferral. Record a disposition and rationale for every finding, including recommendations left open. If progress depends on a decision, missing prerequisite, or repeated finding with no viable fix, report the unresolved finding and the decision or evidence needed to resume.

## 4. Verify and report

- Verify the current candidate against the original request, the specification, the requirements prompt, design expectations, the approved plan, and any approved deviations. Follow the [Plan Verifier guidance](../../../docs/development-agents.md#plan-verifier). Use the Plan Verifier for delegated work and verify directly for single-agent work. A required check that failed, skipped, or ran against an inapplicable candidate leaves the corresponding requirement unresolved.
- Send unmet items back to the responsible stage. If verification causes a code change, rerun affected checks and repeat Architecture Review on the new candidate. Report what was implemented, the actual check results, architecture findings and their dispositions, and remaining blockers or approved deferrals. Follow the root engineering-insights guidance at wrap-up. Treat publishing as a separate user request.

## Claude Code invocation inputs

$ARGUMENTS

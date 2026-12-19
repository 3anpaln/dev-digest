---
name: implement
description: Execute an approved DevDigest Development Plan through implementation, architecture review, revisions, and final verification.
argument-hint: "[approved plan: reference or text] [mode: single-agent or multi-agent]"
---

# Implement

Run this workflow in the main conversation. Read the repository's `AGENTS.md` and the Implementer definition for the current host. Role links below point to Claude Code definitions. In Codex, use the matching `.codex/agents/<role>.toml` from the repository root. Follow the role and host permission guidance. [Claude Code Implementer](../../agents/implementer.md) · [Codex Implementer](../../../.codex/agents/implementer.toml)

## 1. Load the approved plan

- Use the approved Development Plan and selected execution mode from the conversation or invocation. Accept the plan inline, by path, or as an attachment. Carry forward the original request and any applicable spec revision, supplemental requirements, design assets, and approved deviations.
- Ask for the missing plan, approval, or execution mode before editing. If an input conflicts with the approved plan or an essential source is inaccessible, ask for the specific decision or source needed to proceed.
- Check that each in-scope requirement maps to observable evidence and each required check has an owner and prerequisites. For a complex or high-risk plan, the orchestrator may request preflight using the [Plan Verifier definition](../../agents/plan-verifier.md). Carry the repository base into a new session with the approved inputs.

## 2. Implement and check the candidate

- Record the starting repository state so reviews can distinguish the feature's changes from existing edits. In single-agent mode, execute the plan and verification in the main conversation. In multi-agent mode, give each worker access to the original request and complete plan. Include its acceptance criteria, skill paths and relevant sections, dependencies, owned files, planned test edits, and focused checks.
- The implementer for each slice owns its planned tests and focused checks. When the approved multi-agent plan explicitly assigns a test slice to the [Test Writer](../../agents/test-writer.md), wait until the contract is agreed. Pass the bug or criterion and candidate to the agent and give it sole ownership of the assigned tests, fixtures, and focused checks. The orchestrator owns checks on the integrated candidate.
- When acceptance depends on host permissions or dispatch, exercise that path in the intended host early on a disposable fixture. Record dispatch and the observable outcome separately so a host rejection can be distinguished from a failed product check.
- Integrate the work and run the planned checks or collect evidence that still applies to the integrated candidate, including CI results. Keep the base and identify the candidate by commit or working-tree snapshot. For a design-driven change, include observations of the rendered states and interactions named in the plan.
- Before starting a verification round, collect pending check IDs and group checks by working directory, compatible runner options, and prerequisites. Use one invocation for compatible targets the runner can report individually. Dispatch independent groups in one tool batch when the host supports it. Run dependent checks in order and serialize groups that share writable build output, a database, a port, or another exclusive resource. Collect every group's outcome even if one fails.
- Record evidence per check ID, including related criteria, command, working directory, candidate, exit status, and executed, failed, and skipped counts where available. Link the CI run or retained local output. Rerun an individual check if the grouped result leaves its outcome unclear. Send relevant failure excerpts to the responsible owner. A required check that self-skips because of a missing prerequisite is blocked.

## 3. Review, revise, and review again

- Run an [Architecture Review](../../agents/architecture-reviewer.md) on the integrated candidate against its stated base. Give the reviewer the plan, candidate diff, affected boundaries, and actual check evidence. Supply the diff and results directly to reviewers with no shell access. In single-agent mode, do a distinct static review pass using the same criteria.
- Run the dedicated [Security Reviewer](../../agents/security-reviewer.md) only at the user's explicit request. Pass the specific control, candidate diff, stated base, and relevant results. It can run alongside Architecture Review against the same candidate. Implementers run the focused security checks applicable to their changes. For other behavioral risks such as retries, stale state, or compatibility, scope the review to the affected behavior.
- Track each architecture finding with an ID, cited rule and affected files, required action, and disposition. Apply in-scope fixes to the candidate. If a fix changes approved behavior, scope, contract, or architectural ownership, report the finding and ask for an approved plan revision or explicit deviation before making the affected change.
- After fixes, rerun affected checks and repeat Architecture Review on the revised diff. Give the reviewer the prior findings, fix evidence, and revised candidate so they can confirm each resolution and identify regressions. Revisit any other specialist review affected by the changes. Reinvoke the Security Reviewer only when the user's request covers a follow-up.
- Repeat until the current review confirms each blocker is resolved or the user has approved its deferral. Record a disposition and rationale for every finding, including recommendations left open. If progress depends on a decision, missing prerequisite, or repeated finding with no viable fix, report the unresolved finding and the decision or evidence needed to resume.

## 4. Verify and report

- Verify the current candidate against the original request, the specification, the requirements prompt, design expectations, the approved plan, and any approved deviations. Use the [Plan Verifier definition](../../agents/plan-verifier.md) for the verification criteria. Invoke the role for delegated work and verify directly for single-agent work. Include specialist review dispositions and applicable check evidence. A required check that failed, skipped, or ran against an inapplicable candidate leaves the corresponding requirement unresolved.
- Send unmet items back to the responsible stage. If verification causes a code change, rerun affected checks and repeat Architecture Review on the new candidate. Report what was implemented, the actual check results, architecture findings and their dispositions, and remaining blockers or approved deferrals. Follow the root engineering-insights guidance at wrap-up. Treat publishing as a separate user request.

## Shared skill map

Use every row whose trigger matches a changed behavior or boundary. Each skill name below refers to `.claude/skills/<name>/SKILL.md` from the repository root. Read that file directly in either host so agents use the same guidance. Load only relevant supporting references. Follow the project guides for `reviewer-core/` and `e2e/` and add skills when their triggers apply.

| Area | Trigger | Skill or guide |
| --- | --- | --- |
| Repository-wide | Add a use case or change business-rule ownership, a module or layer dependency, a port or adapter, transaction ownership, or who coordinates a side effect | `onion-architecture` |
| Client routes and layout | Change App Router files, navigation, rendering mode, or server/client boundaries | `next-best-practices` |
| Client ownership | Place, move, split, or share components, helpers, hooks, or feature logic | `frontend-architecture` |
| Client component behavior | Change rendering, state, identity, hooks, or effects | `react-best-practices` |
| Client API and cache | Change queries, mutations, cache keys, invalidation, or polling | `tanstack-query-best-practices` |
| Client tests | Change React component or hook tests | `react-testing-library` |
| Server HTTP | Change routes, handlers, plugins, hooks, or HTTP error handling in any registered feature | `fastify-best-practices`. Find feature ownership in [the registry](../../../server/src/modules/index.ts). |
| Server indexing | Change the indexing pipeline, index state, or a caller of its public facade | [Repo-intel reference](../../../server/src/modules/repo-intel/README.md) plus any matching skills |
| Server persistence | Change Drizzle queries, mapping, transactions, or migrations | `drizzle-orm-patterns` |
| Server schema | Change PostgreSQL tables, columns, constraints, or indexes | `postgresql-table-design` and, for Drizzle changes, `drizzle-orm-patterns` |
| Runtime schemas and shared contracts | Change a Zod schema, shared API shape, or engine output validation | `zod` plus matching producer and consumer skills. Check both vendored contract copies and their callers for shared API changes. |
| Review engine | Change review strategies, model inputs, output, or scoring | [Engine guide](../../../reviewer-core/AGENTS.md) and relevant engine references |
| DevDigest MCP | Change the stdio adapter, tool catalog, API mapping, or adapter tests | [MCP verification guide](../../../devdigest-mcp/README.md#verification) and matching runtime schema or TypeScript guidance |
| Browser flows | Change a seeded journey or the browser test harness | [E2E guide](../../../e2e/AGENTS.md) and neighboring flows |
| TypeScript | Change advanced types, compiler configuration, or tooling | `typescript-expert` |
| Documentation | Record a significant decision or update public API documentation within scope | `documentation-and-adrs` |

Use `onion-architecture` for backend ownership and dependency rules, including cross-package changes that affect them. Moving selection policy from a client hook into a server use case also calls for `frontend-architecture` on the client side.

Formal architecture, security, and PR reviews are separate assignments.

## Claude Code invocation inputs

$ARGUMENTS

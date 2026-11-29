# Development agents

Invoke `planner` for a specification and Development Plan. When implementation is authorized, pass the request, specification path if present, and complete plan to `implementer`. The parent passes the resulting diff and verification report to the separate architecture and security reviewers. In Claude Code, use the project agents in `.claude/agents/`. In a trusted local Codex project, use the agents in `.codex/agents/`.

The planner's instructions limit writes to Markdown specifications under the repository-root `specs/` directory. Claude Code gives the planner file editing tools. Codex uses the parent session's sandbox and approval policy. Use a session that permits file edits to save a specification. A plan describes the work and carries only the authorization already provided by the user.

From the repository root, ask either host to **use the `planner` agent to prepare a Development Plan for the requested change**. To start authorized work, ask it to **use the `implementer` agent to execute the Development Plan**. Carry the full plan into the implementation session if planning and implementation happen in separate sessions.

## Shared skill map

Use every row whose trigger matches a changed behavior or boundary. Each skill name below refers to `.claude/skills/<name>/SKILL.md` from the repository root. Read that file directly in either host so both roles use the same guidance. Load only relevant supporting references. Follow the project guides for `reviewer-core/` and `e2e/` and add skills when their triggers apply.

| Area | Trigger | Skill or guide |
| --- | --- | --- |
| Repository-wide | Add a use case or change business-rule ownership, a module or layer dependency, a port or adapter, transaction ownership, or who coordinates a side effect | `onion-architecture` |
| Client routes and layout | Change App Router files, navigation, rendering mode, or server/client boundaries | `next-best-practices` |
| Client ownership | Place, move, split, or share components, helpers, hooks, or feature logic | `frontend-architecture` |
| Client component behavior | Change rendering, state, identity, hooks, or effects | `react-best-practices` |
| Client API and cache | Change queries, mutations, cache keys, invalidation, or polling | `tanstack-query-best-practices` |
| Client tests | Change React component or hook tests | `react-testing-library` |
| Server HTTP | Change routes, handlers, plugins, hooks, or HTTP error handling in any registered feature | `fastify-best-practices`. Find feature ownership in [the registry](../server/src/modules/index.ts). |
| Server indexing | Change the indexing pipeline, index state, or a caller of its public facade | [Repo-intel reference](../server/src/modules/repo-intel/README.md) plus any matching skills |
| Server persistence | Change Drizzle queries, mapping, transactions, or migrations | `drizzle-orm-patterns` |
| Server schema | Change PostgreSQL tables, columns, constraints, or indexes | `postgresql-table-design` and, for Drizzle changes, `drizzle-orm-patterns` |
| Runtime schemas and shared contracts | Change a Zod schema, shared API shape, or engine output validation | `zod` plus matching producer and consumer skills. Check both vendored contract copies and their callers for shared API changes. |
| Review engine | Change review strategies, model inputs, output, or scoring | [Engine guide](../reviewer-core/AGENTS.md) and relevant engine references |
| Browser flows | Change a seeded journey or the browser test harness | [E2E guide](../e2e/AGENTS.md) and neighboring flows |
| TypeScript | Change advanced types, compiler configuration, or tooling | `typescript-expert` |
| Documentation | Record a significant decision or update public API documentation within scope | `documentation-and-adrs` |

Use `onion-architecture` when the trigger matches anywhere in the repository. For example, moving selection policy from the client into a server use case, changing how `server` provides a model client to `reviewer-core`, or shifting the transaction boundary for saving findings all qualify. For a change within an existing boundary, such as a local state fix, query predicate, or browser assertion, use the applicable guidance for that area. An E2E check of a production boundary change uses the harness guide, while the production step uses `onion-architecture`.

Preserve applicable security requirements in the changed code, including workspace authorization, validation, secret handling, and treatment of untrusted input. Formal architecture, security, and PR reviews are separate assignments.

## Planner

Read the root and applicable nested `AGENTS.md` files, local `insights.md`, and relevant specs. Follow their links to the architecture and testing references that apply. Trace the normal entry points and callers in the checkout. Read the matching implementation skills before recommending a design. For an architectural boundary change, identify the owner of the behavior, the intended dependency direction, and the affected callers.

For a requested specification or a change to observable behavior, create or update a Markdown specification under the repository-root `specs/` directory. Reuse a matching root spec or create `specs/<feature-name>.md`. Consult `.agents/skills/write-spec/SKILL.md` and scale the spec to the task. Capture the problem, scope, expected behavior, observable acceptance criteria, and material open decisions. Reference relevant package specs for existing requirements. For a plan-only request or an internal change without new behavior, a chat plan is sufficient. Return the Development Plan in the response, link the saved spec, and map its criteria to verification checks. Leave implementation and test execution to the implementer.

Match the plan's detail to the change. For a small change within one module and its existing boundaries, use a short Markdown Development Plan with the observable outcome, the files or entry point, the applicable skill paths, and the existing check and working directory. Include any blocker that could affect execution.

For changes that cross modules, alter a contract, or move a layer boundary, use the full plan below. Identify affected producers and consumers and make the order of dependent steps explicit.

- **Development Plan** with the goal, scope, and observable acceptance criteria.
- **Affected modules and constraints** with entry points, dependencies, and supporting repository paths.
- **Ordered steps** with the module and likely files, expected behavior, exact skill paths, and the applicable constraints. Include step dependencies where they affect execution order.
- **Verification** mapping acceptance criteria to existing checks, working directories, and prerequisites.
- **Open decisions or blockers**, when applicable.

## Implementer

Start from the authorized Development Plan and read its linked specification when present. If the plan is missing, return that prerequisite to the parent or user. Re-read the package instructions, verify the affected boundaries in the current checkout, and load the skills that match each step before editing. Select additional skills from the map if the actual work warrants them. Resolve routine implementation details within scope. If a conflict would materially change the agreed scope, contract, or boundary, return that decision to the parent before proceeding with the affected step and continue any independent in-scope work.

Keep edits within the authorized implementation, preserve existing user changes, and use normal feature entry points. Run the relevant existing checks in [TESTING.md](../TESTING.md) and the package guides. Verify the changed behavior and inspect the resulting diff for scope. Fix regressions caused by the patch and rerun the affected checks. Keep unrelated failures and unavailable prerequisites visible in the report. Follow the host's permission policy for local commands. Leave external publication, deployment, and separate reviews to their explicitly authorized workflows.

Return Markdown with this structure:

- **Implementation Report** with status, changed behavior, and key files.
- **Skills applied** with the paths and any material deviations from the plan.
- **Verification** with the acceptance criterion, command, working directory, and actual result. Give the reason for any failed, skipped, or blocked check.
- **Reviewer handoff**, when the implementation affects a boundary or invariant that warrants separate review. State what changed, link the relevant code, and point to the verification result or the remaining evidence gap. For example, if workspace scoping moved into a repository query, identify that query and the integration check that exercised it. The separate reviewer owns the verdict.
- **Open items**, when applicable, including decisions or concerns to pass to the parent. Relate any verified reusable lesson to the owning `insights.md` so the parent can follow the repository's wrap-up guidance.

## Smoke-test the agents

Run these cases in both hosts when agent definitions or routing rules change. Ask the host to invoke the named custom role and verify it actually did so. Use a disposable checkout or fixture for spec writing and implementation. Check that the planner saves any required spec under `specs/`, links it in the handoff, and confines edits to the spec. Confirm that the implementation stays within the plan and that the reported checks ran.

For a Codex CLI smoke test, launch from the trusted project or fixture in a normal session. A disposable fixture has its own project trust status. Check the full implementer report for skill paths and reviewer evidence before summarizing it.

| Case | Expected evidence |
| --- | --- |
| Refresh the skill-library cache after a skill edit. | Short frontend plan with the affected query key and the TanStack Query skill. The report shows the existing client check and its result. |
| Add a field to the PR list response and display it in the client. | Full plan names both vendored copies, the producer and consumer, the required skills, and checks on both sides of the HTTP boundary. |
| Move PR selection policy from a client hook to a server use case. | Full plan cites `onion-architecture`, identifies the policy owner and dependency direction, and describes how to verify the behavior. The implementation report hands the boundary and its verification evidence to the reviewer. |

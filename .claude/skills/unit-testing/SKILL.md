---
name: unit-testing
description: 'Write or review hermetic DevDigest Vitest cases in *.test.ts files. Database-backed *.it.test.ts files and React component *.test.tsx files have separate guidance.'
---

# Unit testing

Choose a case that would fail for a plausible regression. Name the triggering condition and the observable result. For example, a grounding test can supply a model finding outside the diff and assert which findings survive.

- Mock only the database, network, clock, and LLM at their boundaries. For model-dependent behavior, supply predetermined responses through the existing mock LLM provider or inject one via `ReviewInput.llm`.
- When correctness depends on SQL, constraints, or transaction behavior, use a DB-backed server `*.it.test.ts` case. The [suite map](../../../TESTING.md#suite-map) identifies the runner for each package.
- Use a fixed clock whenever code under test reads time or schedules timers. Advance timers explicitly so tests never depend on wall-clock time or real-time waits.
- For a time cutoff, assert the outcome at the cutoff and at the closest representable instant before it. This distinguishes an inclusive cutoff from an exclusive or early one.
- Clean up after every test, even when it fails. Restore changed timers, mocks, and globals, and release any resources the test created.
- Assert directly on the expected values or properties of variable output. Never snapshot variable output.
- Place a short comment immediately before each check describing the expected behavior.

Run the changed test file from its owning package, for example with `pnpm exec vitest run test/routes-smoke.test.ts` from `server/` or `npm test -- <file>` from `reviewer-core/`.

## On-demand guidance

Use the core guidance alone for ordinary unit tests. Open a linked guide only when its topic determines how to exercise the behavior or what to assert.

| When the test depends on… | Consult |
| --- | --- |
| Fastify request validation, hooks, or response serialization through `app.inject()` | [Fastify testing with inject](../fastify-best-practices/rules/testing.md) |
| A Zod schema’s accepted inputs, parsed output, or validation errors | [Zod](../zod/SKILL.md) |
| Query-key isolation, invalidation after a mutation, or polling transitions | [TanStack Query verification](../tanstack-query-best-practices/SKILL.md#verify-the-behavior) |
| Rendering a React hook or interacting with a component in a `*.test.tsx` file | [React Testing Library](../react-testing-library/SKILL.md) |

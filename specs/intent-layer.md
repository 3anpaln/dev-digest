# PR Intent Layer

Implemented in DevDigest Studio.

## Problem

The review engine sees what changed, but the motivation for a PR often lives in its description, a linked issue, or a plan. Reviewers need to see which scope the system inferred and whether the source material supports it. A review run should focus its findings on that scope while retaining a grounded signal for critical defects outside it.

## Data sources and confidence

| Evidence | Collection and prompt input |
| --- | --- |
| PR title and description | Use the workspace-authorized PR snapshot. Refresh from GitHub when initiating a manual re-evaluation and preserve offline review using local data. The title and description must correspond to the revision being classified. |
| Linked issue or ticket | Resolve references in the description, including supported short GitHub issue references and explicit links. Use the existing authenticated GitHub adapter for GitHub issue identifiers. Read public HTTPS tickets through the document reader. Bare external ticket IDs and private tracker links without an available reader appear as unavailable evidence. Include the retrieved title and bounded text with source attribution. |
| Plan or specification | Resolve linked repository documents at their specified revision, or at the PR head for eligible relative links. Read public Markdown, text, and HTML through a bounded HTTPS reader. Private GitHub documents in the PR repository use its authenticated API. Other sign-in-only or unsupported document formats appear as unavailable. Include each accessible source's bounded text in the classifier input. |
| Changed files and hunk headers | Project the diff into file paths and hunk headers, including the header's context, when available. Include file paths even when their patches lack text hunks. Keep the raw diff and all added, removed, and context lines out of the classifier input. |

The classifier returns `Intent` with `summary`, `in_scope`, and `out_of_scope`. Keep scope lists empty when evidence cannot support specific boundaries. The server assigns an evidence-based confidence tier and attaches source kinds and availability. Title and change metadata alone yield low confidence. An explicit unavailable link yields a visible context gap and lowers confidence when it limits the evidence. An accessible issue or specification can support greater confidence even when the description mostly contains links. Source text is treated as evidence throughout, including when it contains instructions or conflicts with another source.

## Call sequence and ownership

1. The review routes use the authenticated workspace and internal PR ID. The existing review-start endpoint creates run IDs and returns while the executor does shared work in the background.
2. After loading the PR diff, the executor asks the Intent Layer for the intent applicable to that PR snapshot. Use a current stored intent when available. For a missing or stale intent, collect evidence, resolve the workspace's `review_intent` model, and make one separate structured classification call for the PR batch before any main review calls. Concurrent requests for the same PR revision should reuse in-flight work. Explicit re-evaluation bypasses the saved result and re-reads sources.
3. Validate and persist the result, evidence metadata, model, and revision together. Guard against writes that would replace a newer PR snapshot with older evidence. A source failure becomes a provenance status. A classifier failure leaves the previous result readable and allows the queued review to continue without applying an unavailable or stale intent.
4. The server supplies the same structured intent to each agent in a review batch. `reviewer-core` formats it as delimited untrusted evidence in the common prompt builder, for both single-pass and per-file review prompts. The engine takes intent as optional input and owns prompt rendering and candidate filtering. GitHub, source fetching, the classifier call, and storage remain server responsibilities.
5. The engine grounds and merges candidate findings using its existing gate. Retain in-scope and uncertain findings. With supported scope, drop findings explicitly identified as outside scope, keeping the highest-confidence grounded `CRITICAL` result from that group as a single signal per review. Use stable ordering for ties. Keep all critical findings within scope. An inferred low-confidence intent should still inform the review prompt, but weak evidence alone should never suppress findings. Score, counts, and the published review should reflect the retained findings. A defect caused by the PR belongs to review scope even when it lies outside the author's stated objective.

## Persistence and API

Reuse `pr_intent`, keyed by `pr_id` with the existing cascading foreign key. Map `summary` to the current `intent` text column and retain the existing JSON scope arrays. Add classification metadata for the PR revision, timestamp, model, confidence, and bounded, sanitized source provenance. A saved intent needs a stable head/title/description identity so edits on the same head can mark it stale. Treat rows from before the new metadata as unverified and eligible for re-evaluation. Use a new Drizzle migration and append the journal entry.

| Operation | Behavior |
| --- | --- |
| `GET /pulls/:id/intent` | Read saved intent or an empty result by workspace-authorized internal PR ID. Return whether the result is current or stale. This read does not call a model. |
| `POST /pulls/:id/intent` | Re-evaluate the current PR from available evidence, persist it, and return the saved intent. Return an actionable error for a model failure and retain the last valid result. |
| `POST /pulls/:id/review` | Keep the existing response and queue lifecycle. Apply a shared intent in the background. |
| Settings | Reuse `settings.feature_models.review_intent`, update its built-in default to a low-cost OpenRouter Flash-class model, and resolve the existing picker value independently from the agent's model. |

Keep the `Intent` and `PrIntentRecord` contracts in sync in both vendored shared directories. Preserve compatibility with older records and engine callers that omit intent.

## Prompt and observability

- The classifier system prompt asks for motivation, scope, and evidence-supported limits. It asks the model to leave gaps unfilled. Send the PR metadata, issue/spec excerpts, and file/hunk metadata in clearly separated untrusted sections, under fixed per-component and total input budgets. Validate structured output with the existing provider interface and bounded Zod schema.
- The review prompt includes the intent summary and scope, along with confidence as applicable. The trusted review instructions still require reporting real defects with their actual severity. Only the engine applies the scope policy after grounding.
- Log classifier model, duration, bounded component names and sizes, source kinds and availability, estimated input tokens, returned usage if available, reuse or refresh, and classified failure categories. Where the run trace displays intent prework, use sanitized metadata and keep the classifier's shared request distinct from per-agent review calls. Keep credentials, source bodies, raw classifier output, private URL query parameters, and diff text out of classifier telemetry.

## Interface

Place the Intent card on the PR Overview and above the agent review results. Use the design reference's summary and paired scope lists, with a stacked layout on narrow screens. Display evidence confidence, which sources informed the result, and any unavailable sources. Show empty, loading, stale, and error states and a Re-evaluate intent action. Keep a saved card visible during refresh. Update the intent query for this PR after a successful refresh or relevant review completion. Use existing Settings → Feature Models controls to pick and display the intent model.

## Risks and controls

| Risk | Control |
| --- | --- |
| PR content tries to instruct models | Delimit each source as untrusted, restrict the structured output, and apply finding policy in code. |
| Outbound requests expose internal services or credentials | Route external reads through an HTTPS reader that blocks private destinations, validates every redirect and actual connection destination, and never forwards GitHub credentials. Bound reads by time, source count, and bytes. Use a repository-specific adapter for private GitHub documents. |
| A link cannot be accessed | Record a missing or unsupported source and explain the resulting limitation in the card. Avoid inferring details from the URL alone. |
| Slow or failed model call delays the review | Reuse a fresh classification, enforce bounded provider calls, and preserve normal review execution on classifier failure. |
| Scope suppresses important findings | Apply only explicit scope decisions after grounding, preserve uncertainty, and retain at least one grounded out-of-scope critical signal when present. |
| Concurrent edits or refresh mix snapshots | Bind classification and writes to the PR revision. Prevent stale completion from overriding newer work and show the revision state to the user. |

## Acceptance criteria

1. A PR with an accessible ticket and plan sends both source excerpts, title and description, file names, and hunk headers to a single separate model call for the review batch. The classifier prompt contains no diff body. Telemetry includes estimated and reported token counts while excluding credentials and source text.
2. A blank description yields low confidence and uses the title, paths, and hunk headers. An inaccessible linked document is marked unavailable without fabricated content. An accessible plan can change the resulting scope.
3. Opening the PR before classification makes no model calls. A saved intent survives reload. A head or relevant metadata change makes the saved intent stale and manual re-evaluation stores and displays the replacement. An old completion cannot overwrite the replacement and another workspace cannot read or re-evaluate the PR's intent.
4. Single-pass and map-reduce review prompts include the same intent. A grounded out-of-scope ordinary finding is filtered when the scope is supported. Multiple grounded out-of-scope criticals produce one retained signal per review. In-scope and uncertain findings survive, and review counts and score match the findings retained.
5. A classifier failure preserves existing review execution and provides a visible refresh error when triggered manually. A saved intent remains readable. Reviews with no intent remain compatible with existing engine callers.
6. The PR card displays summary, scope, confidence, available and unavailable evidence, and refresh controls. The independent Settings picker changes the classifier request model without changing the agent's request model.

## Development Plan

1. Align the contracts in `server/src/vendor/shared/contracts/` and `client/src/vendor/shared/contracts/`. Define the classifier output and persisted API response separately so source statuses and confidence come from the server. Extend `server/src/db/schema/reviews.ts` and the review repository to map and atomically upsert the existing PR intent plus provenance. Add an append-only migration. Apply [onion-architecture](../.claude/skills/onion-architecture/SKILL.md), [zod](../.claude/skills/zod/SKILL.md), [drizzle-orm-patterns](../.claude/skills/drizzle-orm-patterns/SKILL.md), and [postgresql-table-design](../.claude/skills/postgresql-table-design/SKILL.md).
2. Add intent application orchestration under the server pulls feature with narrow dependencies for source reads, storage, and classification. Reuse the diff loader and adapter ports, map linked evidence and missing context, and assemble a bounded metadata-only classifier prompt. Bind `resolveFeatureModel` to `review_intent`, update the existing registries and client picker default, and use the injected OpenRouter provider. Return safe diagnostics and timings through the review logger and manual refresh route. Apply [onion-architecture](../.claude/skills/onion-architecture/SKILL.md), [zod](../.claude/skills/zod/SKILL.md), and [security](../.claude/skills/security/SKILL.md).
3. Connect the review executor's shared prework and route handlers to the same use case. Keep authorization at each data boundary. In `reviewer-core/src/prompt.ts` and `reviewer-core/src/review/run.ts`, add optional intent evidence and the shared scope policy, retaining grounding as a prerequisite. Apply [fastify-best-practices](../.claude/skills/fastify-best-practices/SKILL.md), [onion-architecture](../.claude/skills/onion-architecture/SKILL.md), [zod](../.claude/skills/zod/SKILL.md), and the [engine guide](../reviewer-core/AGENTS.md).
4. Add the PR-bound read and re-evaluate hooks in `client/src/lib/hooks/` and the private card under the PR detail `_components/`. Reuse existing design tokens, accessible controls, and query invalidation on review completion. Implement the UI after the API response is shaped. Apply [frontend-architecture](../.claude/skills/frontend-architecture/SKILL.md), [next-best-practices](../.claude/skills/next-best-practices/SKILL.md), [react-best-practices](../.claude/skills/react-best-practices/SKILL.md), [tanstack-query-best-practices](../.claude/skills/tanstack-query-best-practices/SKILL.md), and [react-testing-library](../.claude/skills/react-testing-library/SKILL.md) for client behavior checks.

| Criteria | Verification |
| --- | --- |
| 1–2, 5 | From `server/`, run DB-free `pnpm exec vitest run --exclude '**/*.it.test.ts'` with stubbed adapters. Check the structured request, link availability, telemetry redaction, reuse, and failure handling. |
| 3, 5–6 | From `server/`, run `pnpm exec vitest run .it.test` with Docker/PostgreSQL and stubbed model/GitHub. Check workspace access, persisted revision changes, refresh, and the existing settings workflow. |
| 4–5 | From `reviewer-core/`, run `npm run build` and `npm test`. Exercise both prompt strategies, grounding before filtering, the single critical signal, and final scoring. |
| 6 | From `client/`, run `pnpm typecheck` and `pnpm test`. Check the populated and unavailable card states and refresh behavior. Verify the PR view builds or renders with the updated contracts. |

Use Node.js 22, TypeScript 5, and each package's existing lockfile. Use the smallest hermetic seam tests that verify the new behavior. Provider contracts and price assumptions should be checked against current OpenRouter documentation if the implementation changes beyond the repository's established provider contract. A deployment that restricts extra outbound traffic can still resolve repository-native evidence and show unavailable external sources.

Model and outbound request references. [OpenRouter DeepSeek V4 Flash 0731](https://openrouter.ai/deepseek/deepseek-v4-flash-20260731) · [OpenRouter structured outputs](https://openrouter.ai/docs/guides/features/structured-outputs) · [OWASP SSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)

Existing behavior references: [PR detail](../client/specs/pr-detail.md), [review runs](../server/specs/review-runs.md), [engine grounding](../reviewer-core/specs/grounding.md), and [test coverage](../TESTING.md).

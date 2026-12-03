# Smart Diff

## Problem and outcome

Reviewers open Files changed to inspect a pull request, but the GitHub file order can put generated changes beside business logic. They must also switch to Agent runs to read a finding and then locate its source line. Smart Diff puts core files first and makes persisted review findings available beside the relevant code.

## Acceptance criteria

1. Files changed defaults to **Smart order** and shows Core, Tests, Wiring, Docs, and Boilerplate in that order. Categories with findings open by default, including when findings load after the categories. Manual expansion and collapse take precedence. Within an affected category, files with findings appear in the open **Findings** section, ranked by their highest severity. Preserve PR detail order within each rank. The remaining files appear in the collapsed **Other files** section in PR detail order. Categories without findings show their file list directly when opened. Each changed file appears once and keeps its diff stats and patch. **Original order** shows a flat list in the order supplied by PR detail. The original list is available while grouping loads, if it fails, or if the grouping response has incomplete file coverage.
2. Each category header shows its total files and how many files have findings. The **Findings** section header shows individual finding counts by severity, including accepted and dismissed findings, and omits zero counts. These counts remain visible when the section is collapsed. A labeled indicator on each affected file stays visible when the file is collapsed. In Smart order, files with blockers open by default regardless of size or patch availability. Other Docs and Boilerplate file bodies start closed. Apply the existing 200-line expansion rule to other files and in Original order.
3. Both orders show the same findings. Match a finding to the exact file path and `RIGHT:${finding.start_line}` through the existing parsed diff. Show multiple findings beneath the same line. Show findings with unavailable right-side anchors in that file's card, including when the patch is null or truncated. Findings for files outside the displayed PR diff remain available in Agent runs.
4. Each annotated diff line shows a color-coded Blocker, Warning, or Suggestion badge for each severity present, highest first, even when its finding cards are collapsed. A finding card shows the existing severity style and its title, rationale, suggestion when present, and Accept and Dismiss controls. These use the same persisted state and review cache as Agent runs. Accepted and dismissed findings remain visible with their state. The GitHub comment toggle, threads, and composer continue to work alongside findings.
5. `GET /pulls/:id/smart-diff` uses the authenticated workspace and the internal PR ID, returns `SmartDiffResponse`, and returns 404 for an unavailable PR. It reuses the persisted PR snapshot and findings. If a PR has been imported without file details, the route loads them through the existing detail path. Return unique positive `start_line` values in ascending order as `finding_lines` for each file. Both vendored copies of `brief.ts` expose identical role enums.

## Classification

Match the first applicable rule for a GitHub repository path. File name rules apply to basenames at any depth. `dist/`, `build/`, `e2e/`, `.github/`, `.claude/`, and `docs/` refer to root prefixes. Directory segment rules for `__snapshots__`, `test`, `tests`, and `__tests__` apply at any depth.

| Priority | Role | Patterns |
| --- | --- | --- |
| 1 | Boilerplate | `*.lock`, `pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `dist/**`, `build/**`, `**/__snapshots__/**`, `*.snap`, `*.generated.*`, `*.min.js` |
| 2 | Tests | `*.test.ts`, `*.test.tsx`, `*.it.test.ts`, `*.spec.ts`, `**/test/**`, `**/tests/**`, `**/__tests__/**`, `e2e/**` |
| 3 | Wiring | `index.ts`, `index.js`, `*.config.*`, `tsconfig*.json`, `.eslintrc*`, `.env*`, `docker-compose*.yml`, `.github/**`, `.claude/**` |
| 4 | Docs | `*.md`, `docs/**`, `README*`, `CHANGELOG*`, `LICENSE` |
| 5 | Core | All remaining paths |

| Test path | Expected role | Decision |
| --- | --- | --- |
| `src/__tests__/__snapshots__/x.snap` | Boilerplate | Snapshot rules take precedence over the test directory. |
| `.claude/skills/security/SKILL.md` | Wiring | This Markdown file configures agent behavior. |
| `e2e/README.md` | Tests | The end-to-end directory takes precedence over documentation rules. |
| `client/pnpm-lock.yaml` | Boilerplate | Named lockfiles match at any depth. |
| `server/src/payments.it.test.ts` | Tests | Integration tests use the test suffix. |
| `src/api/index.ts` | Wiring | Common barrel names match at any depth. |
| `docs/specification.txt` | Docs | Files in the root docs directory are documentation. |
| `src/payments/charge.ts` | Core | The path falls through to business logic. |

## API and UI ownership

The pulls module owns grouping and the response. PR detail supplies the file order and patches. The PR page already loads persisted reviews for Agent runs through `usePrReviews`, so it can also pass those findings to Files changed. Derive the visible indicators and cards from that shared data to reflect finding actions and review updates. Match persisted findings from the PR's reviews because the review transport supplies no per-review head SHA. Attach findings only to a right-side line present in the current patch, with a file-level fallback for missing anchors.

The response includes `split_suggestion` for contract compatibility. Use PR-level additions plus deletions for `total_lines` so partial file snapshots still report the full size. Flag `too_big` starting at 400 changed lines, matching the existing Large PR size. For a large PR with at least two roles, provide one proposed split per group as a starting point for review. The requested UI covers ordering and findings.

## Development Plan

| Step | Entry points and expected change | Skills |
| --- | --- | --- |
| 1. Extend the shared role enum | Update `client/src/vendor/shared/contracts/brief.ts` and `server/src/vendor/shared/contracts/brief.ts` together. Keep `SmartDiffResponse` in both `review-api.ts` copies as the existing alias. | [Zod](../.claude/skills/zod/SKILL.md) |
| 2. Serve Smart Diff | In `server/src/modules/pulls/`, put first-match classification and grouping in a testable policy function. Register the endpoint in `routes.ts` using `IdParams`, authenticated workspace context, and `SmartDiffResponse`. Reuse the snapshot reader and a workspace-scoped finding read. Keep Fastify and persistence dependencies outside the grouping function. | [Onion architecture](../.claude/skills/onion-architecture/SKILL.md), [Fastify](../.claude/skills/fastify-best-practices/SKILL.md), [Drizzle](../.claude/skills/drizzle-orm-patterns/SKILL.md) |
| 3. Present grouped files | After steps 1 and 2, load Smart Diff through the typed client and an internal-PR-scoped query in `client/src/lib/hooks/`. Add the order selector and expandable groups through the PR page's `_components/DiffTab/`. Resolve grouped paths back to the existing PR files and take original order directly from `PrDetail.files`. Localize role names and counts in `client/messages/en/prReview.json`. | [Next.js](../.claude/skills/next-best-practices/SKILL.md), [Frontend architecture](../.claude/skills/frontend-architecture/SKILL.md), [React](../.claude/skills/react-best-practices/SKILL.md), [TanStack Query](../.claude/skills/tanstack-query-best-practices/SKILL.md), [UI/UX](../.agents/skills/ui-ux-pro-max/SKILL.md) |
| 4. Present and update findings | At the PR page boundary, pass the existing findings into `DiffTab` and use `useFindingAction`. Extend `client/src/components/diff-viewer/` to show file indicators, inline severity and cards, and fallback findings. Keep page-specific text and action composition in `_components/` and use the existing `FindingCard` and `SeverityBadge` styles. | [Frontend architecture](../.claude/skills/frontend-architecture/SKILL.md), [React](../.claude/skills/react-best-practices/SKILL.md), [TanStack Query](../.claude/skills/tanstack-query-best-practices/SKILL.md) |
| 5. Verify the feature and document the endpoint | Add classification table tests, an injected endpoint check, and a rendered interaction test. Add the endpoint to the server API map as part of the implementation. | [React Testing Library](../.claude/skills/react-testing-library/SKILL.md), [Fastify](../.claude/skills/fastify-best-practices/SKILL.md), [Documentation](../.claude/skills/documentation-and-adrs/SKILL.md) |

### Verification

| Criteria | Check | Working directory and prerequisites |
| --- | --- | --- |
| 1, 5 | Run `pnpm exec vitest run --exclude '**/*.it.test.ts'` for classification precedence, group order and projections. Check the two contract copies for equality and run `pnpm typecheck`. | `server/`, Node 22, pnpm 10, server and reviewer-core dependencies |
| 5 | Run the pulls integration check with `pnpm exec vitest run .it.test`. Exercise the persisted offline snapshot, response contract, and inaccessible workspace. | `server/`, Docker and the Postgres integration harness |
| 1–4 | Run `pnpm test` and `pnpm typecheck`. Exercise the order selector, multi-finding file counts, right-side anchoring, unresolved anchors and null patches, finding actions, and GitHub comment interactions. | `client/`, Node 22, pnpm 10, client dependencies |
| 1–4 | Use the seeded PR to check group expansion and counts. Use a fixture with both a patch and a persisted finding to verify placement alongside code. | Seeded stack via `bash scripts/dev.sh` from the repository root and the client interaction tests |

Existing behavior and test conventions are covered in the [PR detail spec](../client/specs/pr-detail.md), [review run spec](../server/specs/review-runs.md), and [testing guide](../TESTING.md).

# L06 Studio conventions experiment

The experiment uses version 1 of a convention skill saved through the L02 scan, accept, draft, and save operations against an isolated database. The scan read the PR detail page from DevDigest's `feature/eval-pipeline` commit `988454f42b8d343c89b6d727f3511de283c2ad1e`. The extraction adapter supplied a fixed proposal corroborated by three real source lines. The save operation narrowed its scope to the PR detail page. The export script repeats the scan and verifies the saved version matches the draft. [Export](../../server/test/fixtures/export-studio-convention.ts) · [Frozen body](../../evals/skills/studio-conventions/snapshot.md)

The cases cover the duplicate Intent and Overview keys from PR #27, the bare DiffTab key from PR #25, and the fixed namespaced keys from PR #27. The DiffTab variant tests the section-namespace convention on a tab whose original conditions avoided a simultaneous collision. The compliant case is the negative control. Case prompts contain focused source hunks. Expected outcomes and judge criteria stay in the scorer. [Source commits and cases](../../evals/skills/studio-conventions/studio-conventions.cases.ts)

## Criteria registered before running

Run full, rule removed, and full restored serially, with five fresh suite trials per phase. Remove the only `Applies to` bullet and retain the Markdown heading. Keep Codex CLI, reviewer and judge model `gpt-6-sol`, tool-free one-turn content requests, fixtures, and scorer fixed. Require each full and restored trial to pass all three cases. Require at least one target case to fail in a majority of valid removal trials and the negative control to stay green throughout. Report reviewer and judge execution failures separately from scoring misses. Report a weak signal under this series without relabeling or changing its fixtures.

From `evals/`, set `EVAL_BACKEND=codex`, `EVAL_MODEL=gpt-6-sol`, and `EVAL_JUDGE_MODEL=gpt-6-sol`. In each phase set `L06_SKILL_PHASE` to `full`, `removed`, or `restored` respectively and run `pnpm run eval:repeat skills/studio-conventions -n 5 --label l06-<phase>`. Run `pnpm run eval:delta l06-full l06-removed l06-restored` after all trials finish. Keep each phase serial because the repeat runner reads a shared append-only journal.

## Results on 2026-12-15

| Case | Full | Rule removed | Restored |
| --- | ---: | ---: | ---: |
| Shared key on overview siblings | 5/5 | 1/5 | 5/5 |
| Bare PR key on the diff section | 5/5 | 0/5 | 5/5 |
| Namespaced overview siblings | 5/5 | 5/5 | 5/5 |
| Entire suite | 5/5 | 0/5 | 5/5 |

The experiment met its registered restoration criterion. The journal contains 15 records per phase. All nine removal-phase failures were review misses. Reviewer and judge execution failures each numbered zero. Codex CLI 0.177.4 used `gpt-6-sol` for both roles. The full and restored effective Markdown share SHA-256 `5fe39eb3fc725cddee591ee6a0ccccdddf12acc5e605143bee4b50c7adcaf613`. The removal digest is `65fce4b136a16f1ca8e6ef61557a4fb4067ddcaf710d155d0dece57b3c44933f`. The exact removed text is the scope bullet and its continuation line in the frozen body. [Frozen body](../../evals/skills/studio-conventions/snapshot.md#L3)

| Repeat label | Trial IDs in the local journal |
| --- | --- |
| `l06-full` | `20261215T152522`, `20261215T152556`, `20261215T152632`, `20261215T152702`, `20261215T152731` |
| `l06-removed` | `20261215T152804`, `20261215T152823`, `20261215T152858`, `20261215T152915`, `20261215T152933` |
| `l06-restored` | `20261215T152951`, `20261215T153019`, `20261215T153047`, `20261215T153117`, `20261215T153148` |

The repeat summaries and delta inputs are `evals/results/repeat-l06-<phase>.json`. The CI selector found `studio-conventions`, and the budget planner allocated five calls to the full suite. Three offline grader tests and the eval package typecheck passed. [Grader tests](../../evals/src/scoring/studio-conventions-grader.test.ts)

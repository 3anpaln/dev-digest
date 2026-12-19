# L06 review prompt sensitivity experiment

[SPEC-05](../../specs/l06-eval-verification.md) asks whether DevDigest can detect a change in review behavior when only the system prompt changes. The scripted check tests the pipeline and the exact expected metrics. The live measurement tests the behavior of the selected model on the same synthetic change.

## Fixture and protocol

The fixture adds two predicates to `src/limits.ts`. A minimum check at line 3 must accept equality, and a capacity check at line 6 must reject equality. A finding at line 8 is forbidden because the sample size meets the stated export contract. The positive and forbidden expectations apply to locations. The scorer uses an exact file match and inclusive line overlap. [Diff, requirements, labels, and complete prompts](../../server/src/modules/evals/l06-fixture.ts) · [Product scorer](../../server/src/modules/evals/scoring.ts)

| Condition | System prompt change |
| --- | --- |
| Baseline | Ask for actionable correctness issues with citations to changed lines. |
| Modified | Check below, at, and above each comparison boundary. Report each mismatch at its exact line and leave conforming defaults alone. |
| Deliberately poor | Skim for style, prioritize literals and names, and allow approximate citations. |

Each run uses one diff, the same ordering of conditions, `single-pass`, and the `location-v2` scorer. Each condition uses one structured generation at most, with transport and schema retries disabled. The live run uses no skills, embeddings, or repository context. The offline runs pin the same fixture, model double, and skill version across prompts. The review engine assembles the prompts and applies the grounding gate in both modes. [Offline control assertions](../../server/test/l06-eval.test.ts) · [Live executor](../../server/src/modules/evals/l06.ts)

| Metric | Calculation |
| --- | --- |
| Location recall | Matched required locations ÷ all required locations. |
| Labeled precision | Matched required locations ÷ the sum of matched locations and forbidden hits. Unjudged findings are excluded. |
| Grounding | Citations kept ÷ all citations checked by the grounding gate. |
| Invalid citations | Citations dropped by the grounding gate. |
| Cases passed | Required matches plus forbidden expectations that received no hit, out of three labeled cases per condition. |

A zero denominator means the ratio is undefined. Live success requires the modified prompt to pass more cases than **each** comparator. The service reports a completed set that fails that comparison as **inconclusive**. A stopped run can retain fewer than three results.

## Offline verification

Run `pnpm verify:l06` from `server/` with Node.js 22 and pnpm 10. The run passed 17 tests across three files, with zero skips, after clearing the database URL and provider credentials and endpoint override in the child process. The scripted provider recorded one fake attempt per condition, no outbound calls, and zero cost. The focused suite compares the actual vendored Zod definitions and pauses an in-flight review while a later source case, model, prompt, and skill version change. The later input still uses the frozen snapshot. [Command](../../server/package.json) · [Focused suite](../../server/test/l06-eval.test.ts)

| Condition | Location recall | Labeled precision | Grounding | Invalid citations | Cases passed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Baseline | 1/2 | 1/2 | 2/3 | 1 | 1/3 |
| Modified | 2/2 | 2/2 | 2/2 | 0 | 3/3 |
| Deliberately poor | 0/2 | 0/1 | 1/2 | 1 | 0/3 |

The modified condition increased location recall and labeled precision by 50 percentage points each versus baseline, increased grounding by 33⅓ points, removed one invalid citation, and passed two more cases. Compared with the modified prompt, the poor condition lost 100 points each in recall and labeled precision, lost 50 points in grounding, added one invalid citation, and passed three fewer cases. The double chooses its findings from the assembled system prompt, so these deltas demonstrate the wiring and scorer.

The separate eight-case exercise covers exact match, partial overlap, inclusive endpoint overlap, wrong-file miss, disjoint-range miss, forbidden hit, forbidden pass, and clean input. It produced 3 matches, 2 misses, 1 forbidden hit, 3 unjudged findings, and 5 passes out of 8. Aggregate recall was 3/5 and labeled precision was 3/4. [Eight-case fixture](../../server/test/fixtures/l06-eval.ts)

## Live measurement

The first run used `openrouter` / `deepseek/deepseek-v4-flash`, a $1.00 USD and 10-request cap, and a 1,024-token output limit. The baseline attempt used all 1,024 output tokens. The worker stopped after the provider attempt failed to yield a scoreable review. OpenRouter reported $0.0001792 against the $0.00070947 reservation. There were no condition scores. This run establishes the operational cost of the failed attempt and supplies no prompt comparison. [Initial API evidence](l06-live-initial.json)

The follow-up used the same model and fixture, increased the output limit to 8,192 for all three conditions, and started a new run with $0.99 and 9 requests. The revised caps leave room for the first run's reservation within the original $1.00 and 10-request allowance. A planned repeat under the same configuration runs only when a complete three-condition set fits inside that experiment's remaining budget.

The follow-up scored all three conditions and was **inconclusive**. Baseline and modified each found both required locations and left the forbidden location alone, so the modified prompt had no room to improve on the measured baseline. The poor prompt found both bugs using broader citations and also flagged the valid sample size. The grounding gate kept that citation because it was inside the diff. The scorer counted it as a forbidden hit. [Follow-up API evidence, including findings and case outcomes](l06-live.json)

| Condition | Location recall | Labeled precision | Grounding | Invalid citations | Cases passed | Input / output tokens | Reserved USD | OpenRouter charge USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline | 2/2 | 2/2 | 2/2 | 0 | 3/3 | 1,645 / 923 | 0.00199971 | 0.00009725926 |
| Modified | 2/2 | 2/2 | 2/2 | 0 | 3/3 | 1,680 / 1,715 | 0.00201798 | 0.00014236460 |
| Deliberately poor | 2/2 | 2/3 | 3/3 | 0 | 2/3 | 1,660 / 1,742 | 0.00200484 | 0.00014331184 |

| Comparison | Recall change | Precision change | Grounding change | Invalid citation change | Cases passed change | Charge change USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Modified minus baseline | 0 pp | 0 pp | 0 pp | 0 | 0 | +0.00004510534 |
| Poor minus modified | 0 pp | −33⅓ pp | 0 pp | 0 | −1 | +0.00000094724 |

The follow-up used three of nine allowed requests in 41.067 seconds and held $0.00602253 against its $0.99 cap. OpenRouter reported $0.00038293570 for the three successful responses. Across both runs there were four confirmed generation attempts, $0.00673200 reserved and $0.00056213570 reported. There were zero uncertain charges and no repeats. The run records contain the UTC timestamps, IDs, token counts, dataset hash, scorer version, and prompt hashes.

The sample is one synthetic diff, one model, and one completed set in a fixed order. It tests sensitivity on this fixture. It cannot estimate score variance, establish a general prompt-quality improvement, or account for provider routing variability. Additional independent sets would be needed to estimate variation across runs.

## Reproduce

1. With a local workspace and API provider credentials configured, apply migrations from `server/` with `pnpm db:migrate`.
2. Open **Settings → Live Sensitivity**. Select the exact provider and model. Save the USD and request caps.
3. Open **Skills Lab → Eval Dashboard**. Select one prompt set and choose **Start live experiment**. The dashboard polls the saved result and displays the pinned settings, attempt counts, charges, reservations, and per-condition metrics.
4. For raw evidence, capture `GET /eval/l06` in that workspace before starting another experiment. The same workflow can be started with `POST /eval/l06` and a fresh UUID in `requestId` plus `sets: 1`. The API validates `PUT /settings/l06` with fields `model`, `maxCostUsd`, and `maxRequests`.

The local measurement ran through those Fastify routes using in-process HTTP injection, a fresh PostgreSQL 16 database, and the real model adapter. Only the synthetic review input went to the generation endpoint. The request budget counts inference attempts. Model discovery precedes inference and is outside that budget. Reservations use a conservative serialized-input allowance, the output-token ceiling, and the model quote. A known charge is reported separately from the amount held against the cap. Uncertain attempts keep their reservations. [API routes](../../server/src/modules/evals/routes.ts) · [Reservation and evidence storage](../../server/src/modules/evals/l06-repository.ts)

## Verification evidence

| Criterion | Check and working directory | Result |
| --- | --- | --- |
| AC-40, AC-43, AC-23, NFR-01 | `pnpm verify:l06` in `server/` | 17 passed, 0 skipped. Exact scripted counts above. |
| Core prerequisite | `pnpm exec vitest run test/evals.it.test.ts test/eval-source.it.test.ts` in `server/` | 14 passed on fresh PostgreSQL, including the pre-eval migration upgrade test. |
| AC-35, AC-36, AC-37, AC-38, NFR-02 | `pnpm exec vitest run test/l06-live.it.test.ts` in `server/` | 8 passed on PostgreSQL with simulated providers. The checks hold an active reservation open during a settings edit, exhaust the request and spend caps separately, advance the actual timeout with a fake clock, and reject a late dispatch. Unpriced and unavailable models stop before inference. |
| Studio Settings and Dashboard | `pnpm test` in `client/` and `pnpm typecheck` and `pnpm build` on a clean copy of the client sources | 97 tests passed, including settings save/reload, explicit submission, polling, and partial results. The clean typecheck and production build passed. Building in `client/` encountered a Windows access error in the existing `.next` cache. |
| Review engine and API | `npm run build` and `npm test` in `reviewer-core/`; `pnpm typecheck` and `pnpm exec vitest run --exclude '**/*.it.test.ts'` in `server/` | Typechecks passed. 43 engine and 324 server unit tests passed. |

The architecture review found no blocking issues in workspace access, orchestration ownership, or durable reservations. This report concerns the product verification exercise. The separate development lab has its own commands and evaluation methodology. [Development evals](../../evals/README.md)

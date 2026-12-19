# SPEC-07 live single-agent and three-agent comparison

On December 19, 2026, six manually launched trials completed on an isolated local stack with seeded `acme/payments-api` PR #482 and fixture head `a1b2c3d4e5f6`. All reviewers used OpenRouter with `deepseek/deepseek-v4-flash` and the seeded version 1 prompts. The single-agent setup used General. The three-agent setup used General, Performance, and Security.

All six runs loaded **zero changed files**. The seeded PR stores file metadata without patch bodies. These measurements cover the live launch and execution path on the empty diff. A representative comparison of code review requires a populated diff. [Seed PR files](../../server/src/db/seed.ts#L126) · [Stored patch fallback](../../server/src/modules/reviews/diff-loader.ts#L56)

## Observations

Elapsed time is the span from the earliest child SSE event to the latest child SSE event, at one-second resolution. Tokens and cost sum the recorded child review traces. Shared intent classification ran on the first trial and was reused on the other five. Its separate usage does not appear in the recorded child trace totals. Provider cache token counts were unavailable.

| Order | Setup | Group run ID | Event span | Input tokens | Output tokens | Recorded review cost |
| ---: | --- | --- | ---: | ---: | ---: | ---: |
| 1 | Single | `ccc48a99-c963-46d0-9b77-d6555ca74faf` | ~9 s | 1,696 | 492 | $0.0002251200 |
| 2 | Three | `c0348a56-98e1-4e32-b899-bd5f92134ba5` | ~4 s | 7,153 | 1,174 | $0.0007170828 |
| 3 | Three | `dcc1604b-6798-4b26-a783-f7ee5cfe895e` | ~3 s | 7,153 | 845 | $0.0003017124 |
| 4 | Single | `7b376953-7f46-4160-99da-7e462f47dfd9` | ~4 s | 1,696 | 413 | $0.0001086288 |
| 5 | Single | `f8c90e1d-e50e-4f6a-bb63-146a13981033` | ~5 s | 1,696 | 809 | $0.0001751568 |
| 6 | Three | `8227ced5-e3e2-468c-9877-bf95731b0387` | ~3 s | 7,153 | 787 | $0.0002918124 |

| Median | Single | Three | Three ÷ single |
| --- | ---: | ---: | ---: |
| Event span | ~5 s | ~3 s | ~0.60× |
| Input tokens | 1,696 | 7,153 | 4.22× |
| Output tokens | 492 | 845 | 1.72× |
| Recorded review cost | $0.0001751568 | $0.0003017124 | 1.72× |

All 12 child runs completed. Total recorded review cost was $0.0018195132. Timing varied across the small sample, and the cold intent calculation affected the first single-agent trial. The observed time ratio is specific to this run.

## Child trace IDs

| Trial | General | Performance | Security |
| ---: | --- | --- | --- |
| 1 | `ba89137f-a13a-4b61-ae0e-0a4589edc6ec` | — | — |
| 2 | `7296e2e4-3e37-4919-8af9-c99570bde8ff` | `9ec6831e-ff14-4645-969d-33ac44c37520` | `ebb20200-93d5-4e93-9032-ff3c96f1c5c3` |
| 3 | `1e2f259f-ad59-4ce7-a291-d5af359558ed` | `2da06869-8615-42b1-855b-cb8f40444ea6` | `4d256b2d-03f2-4db8-a57a-34a5fb090e93` |
| 4 | `1d522ae8-19cb-410a-8ea0-da6c13f7e1df` | — | — |
| 5 | `a1e28f73-c4ee-4105-a00c-ef4ee2d6af58` | — | — |
| 6 | `0dff1f19-1304-47e7-999d-a323cb6e597e` | `6b7f0e38-6c67-4782-9625-7727c7725e44` | `59ae6ac7-6b6f-40df-bce7-ed3f6f6c3c81` |

## Follow-up on dev-digest PR #24

On December 20, 2026 (Europe/Kyiv), six trials were explicitly launched from the PR **Run Review** picker for `3anpaln/dev-digest` PR #24, “lab03.” The isolated database held a verified snapshot generated from local Git. Every trace reported four changed files. The revision was base `ea4cc4c7ea9ba9d318f659f216fcdf12b5ed464c` and head `074230d1a5534629bd6cd46e5171131e9f1c5183`, with 285 additions and 65 deletions. General, Performance, and Security used their seeded version 1 prompts and OpenRouter `deepseek/deepseek-v4-flash`.

| Order | Setup | Group run ID | Event span | Input tokens | Output tokens | Recorded review cost |
| ---: | --- | --- | ---: | ---: | ---: | ---: |
| 1 | Single | `5fc4aa83-1313-44b0-9e2d-fc05cd59fbe2` | ~7 s | 10,001 | 100 | $0.0009180900 |
| 2 | Three | `5c86999c-8a30-4d92-bd49-f670a813fcc0` | ~10 s | 27,977 | 1,350 | $0.0019201140 |
| 3 | Three | `6c78fe60-7202-41ec-906c-4490a3e8a369` | ~17 s | 27,977 | 2,515 | $0.0009290652 |
| 4 | Single | `c9a0ea52-d6ba-419f-9263-fdd722578a21` | ~3 s | 10,142 | 115 | $0.0009334800 |
| 5 | Single | `c00aa50f-9cc9-415d-9771-0f58fa6ddf4b` | ~1 s | 10,142 | 103 | $0.0002124720 |
| 6 | Three | `15691a01-bec9-4efe-a5df-1d59ede7f4e3` | ~11 s | 28,400 | 2,299 | $0.0021152640 |

| Median | Single | Three | Three ÷ single |
| --- | ---: | ---: | ---: |
| Event span | ~3 s | ~11 s | ~3.67× |
| Input tokens | 10,142 | 27,977 | 2.76× |
| Output tokens | 103 | 2,299 | 22.32× |
| Recorded review cost | $0.0009180900 | $0.0019201140 | 2.09× |

Elapsed uses the earliest and latest child SSE timestamps at one-second resolution. Recorded review costs totaled $0.0070284852 for 12 completed children. The shared PR intent call failed on trials 1–3, succeeded on trial 4, and was reused on trials 5–6. Event spans include the wait for that shared step. The child totals cover recorded review usage and omit separate intent usage. Provider cache token counts were unavailable, so cost variation cannot be attributed to cache behavior from these traces. Security was the longest-running child in all three group trials. No findings passed grounding in these runs.

| Trial | General | Performance | Security |
| ---: | --- | --- | --- |
| 1 | `7cdec323-620c-482a-8652-dd0a0033cfe3` | — | — |
| 2 | `7a53776b-fa8e-4ece-be78-9715b2b76a26` | `cb028771-5933-42f9-9987-18df2801042a` | `3abb254d-d560-4dc0-bbc1-828a256766ae` |
| 3 | `1761c450-9f96-4612-83c7-830fd710468f` | `5ff0756a-99db-4969-89f7-985ec145d66b` | `8fd5b748-8943-4403-bd70-b1749c82dd38` |
| 4 | `d137b335-ac2f-4835-a856-57913441591a` | — | — |
| 5 | `3f513af5-c54b-49d3-9c43-40bc28d745ed` | — | — |
| 6 | `d0433353-7c84-4a25-b90f-9a4d53baadb1` | `0738a51a-561a-4647-a659-918e35b9bc07` | `a0074263-94e8-4810-98fa-0c47b9c0143d` |

## Follow-up on dev-digest PR #11

On December 20, 2026 (Europe/Kyiv), six individual requests went through the same grouped launch endpoint used by the picker. The isolated stack used a verified local Git snapshot of `3anpaln/dev-digest` PR #11, “feature/severity-filter,” at base `e6396c16cc868bebeea0bc0db6dee8237fc0aa72` and head `285f80cd8cd3ba7e75ba2367475827107a774e4e`. All trials loaded 29 changed files with 791 additions and 129 deletions. Agent prompts and the OpenRouter model were the same as for PR #24.

| Order | Agents | Group run ID | Event span | Input tokens | Output tokens | Recorded review cost |
| ---: | ---: | --- | ---: | ---: | ---: | ---: |
| 1 | 1 | `f43fdf07-7292-4c3e-ab53-944fd1406332` | ~7 s | 28,182 | 139 | $0.003842100 |
| 2 | 3 | `e57a12c5-714b-4242-ad28-30b9a19d432d` | ~2 s | 85,186 | 537 | $0.008603820 |
| 3 | 3 | `aa86f3cc-8bd0-46c9-8f0f-a51a3f994694` | ~2 s | 85,186 | 437 | $0.002466612 |
| 4 | 1 | `ce93a148-b5c6-4166-9b66-00d1699ef999` | ~2 s | 28,182 | 158 | $0.000805950 |
| 5 | 1 | `cd73d464-6c96-4741-9563-a7f8a9586177` | ~2 s | 28,182 | 148 | $0.000803250 |
| 6 | 3 | `fcb87929-1f8c-4dd8-a073-be6cd2d35a6e` | ~3 s | 85,186 | 586 | $0.002506842 |

| Median | Single | Three | Three ÷ single |
| --- | ---: | ---: | ---: |
| Event span | ~2 s | ~2 s | ~1.00× |
| Input tokens | 28,182 | 85,186 | 3.02× |
| Output tokens | 148 | 537 | 3.63× |
| Recorded review cost | $0.000805950 | $0.002506842 | 3.11× |

All 12 child runs completed and retained no grounded findings. Recorded review charges totaled $0.019028574. The first single-agent run computed PR intent and later trials reused it. Event spans include that shared step and are approximate to one second. Separate intent usage and provider cache token counts were unavailable in the child totals.

| Trial | General | Performance | Security |
| ---: | --- | --- | --- |
| 1 | `694da472-6006-4274-8935-33eeb2c4fa31` | — | — |
| 2 | `c72481ee-821f-42d8-b06c-b3f653116a40` | `af835140-81bd-403b-9a7b-2d53268884ff` | `d06cf772-efef-44bd-9f82-dbc7c7d6f617` |
| 3 | `38fffe20-48a3-4160-a99a-c6b946c13fee` | `25201d19-2caa-4d08-9550-3b702cf23613` | `1bd49ee9-6f79-45fe-bc45-f1d98f6ac6b0` |
| 4 | `b76bc2b3-a8a5-47d4-a988-c1ebdb58cd69` | — | — |
| 5 | `1201b3b0-7125-45d9-a670-fdf2313d318f` | — | — |
| 6 | `3986603e-11f9-4456-9cf4-5472e7c8f513` | `6bfb3220-4218-4e0b-975a-36c308619807` | `05a12c17-fed6-451b-8f4a-dc94a47b29a5` |

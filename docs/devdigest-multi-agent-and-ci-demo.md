# DevDigest multi-agent and CI review demo

The [demo video](devdigest-multi-agent-and-ci-demo.mp4) combines a live Studio review of PR #41, grouped findings from a saved run on PR #36, and a fresh GitHub Actions review of PR #41. The edit shortens waiting between recorded actions. The Actions slides use verified GitHub run, job, log, and PR review data.

## Feature pull requests

| Feature | Implementation PR |
| --- | --- |
| Multi-agent launch, live reviewer statuses, and finding groups | [PR #35](https://github.com/3anpaln/dev-digest/pull/35), merged |
| CI agent export, installation wizard, and Studio CI history | [PR #36](https://github.com/3anpaln/dev-digest/pull/36), merged |

## Multi-agent review

The video starts a new run from **Run Review** on [PR #41](https://github.com/3anpaln/dev-digest/pull/41). The three reviewers share the PR and finish independently. Open **Run history** to compare the saved outcomes and inspect the trace for an individual reviewer.

| Recorded result | Input tokens | Output tokens | Review duration | Retained findings |
| --- | ---: | ---: | ---: | ---: |
| PR #41 · Performance | 6,758 | 2,102 | 13.787 s | 0 |
| PR #41 · Security | 6,630 | 6,180 | 56.239 s | 0 |
| PR #36 · Performance | 150,959 | 7,581 | 44.488 s | 2 |
| PR #36 · General | 150,529 | 16,437 | 76.076 s | 0 |

- **Fresh run on PR #41** (`3dbb5978-78f0-4ad6-812a-001dd3e77afd`). The two completed traces recorded **13,388 input and 8,282 output tokens** and **$0.002250108**. Their last recorded events were about **58 seconds** after the first child event. General was still running more than five minutes after launch, so the group had no final elapsed time or complete token total at the measured checkpoint. It showed zero finding groups and zero conflicts at that point.
- **Saved run on PR #36** (`57f19185-bf72-495d-92ff-f218354359d3`). The two completed traces recorded **301,488 input and 24,018 output tokens** and **$0.029360016**. Security failed without a saved usage trace. Both finding groups are marked as conflicts because Performance flagged the locations and General completed without flagging them. The historical group wall-clock time was unavailable. The longest recorded child review was **76.076 seconds**.

Studio totals come from reviewer traces. Separate PR intent usage and usage without a saved trace are outside those totals. Studio conflict flags describe differences in reviewer results. GitHub reported the demo PR as mergeable after the fresh update.

## GitHub Actions reviewer

An empty commit advanced the existing same-repository `ci-test` branch with its tree unchanged. The `synchronize` event started Actions automatically. The workflow checked out the trusted base revision, verified the bundled runner, and posted a review. Studio **Refresh** imported five results, including the fresh run. Repeating Refresh imported zero duplicates.

| Execution on PR #41 | Job log span | Review duration | Result |
| --- | ---: | ---: | --- |
| [Fresh update at `193bbdefdc81`](https://github.com/3anpaln/dev-digest/actions/runs/50612452060/job/156171654185) | 4.83 s | 1.905 s | Passed, 0 findings, $0.000137358 |
| [Temporary cost regression at `181c2bc`](https://github.com/3anpaln/dev-digest/actions/runs/50610868693/job/156166687427) | 16.62 s | 9.870 s | Failed, 1 critical finding |
| [Revert at `10b2a82`](https://github.com/3anpaln/dev-digest/actions/runs/50610962108/job/156166982873) | 5.22 s | 1.271 s | Passed, 0 findings |

About **14.3 seconds** elapsed between confirmation of the fresh branch update and the [bot review](https://github.com/3anpaln/dev-digest/pull/41#pullrequestreview-6429615259). The job log span measures the first through last timestamp in the job output. CI token counts are unavailable because the bundled runner's [published result](../agent-runner/src/artifact.ts#L36) carries cost and review duration without token counts. Cost was recorded directly from the result.

The temporary regression changed cost addition to subtraction. The [line-level review](https://github.com/3anpaln/dev-digest/pull/41#discussion_r4992414461) and failed check gave the author a concrete fix. The revert triggered a passing review on the same PR.

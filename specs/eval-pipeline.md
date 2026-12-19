# Eval pipeline

PR reviewers can turn a finding into a repeatable location check. Agent and skill maintainers can rerun the frozen review input after a prompt change and compare the saved results. [Review agent regression suite](review-agent-evals.md) · [L06 verification and sensitivity](l06-eval-verification.md)

## Demo acceptance criteria

| Step | Expected Studio behavior |
| --- | --- |
| Finding | Open an eligible PR review finding, accept it, and choose **Turn into eval case**. |
| Case | Preview the frozen input and save the **Must find** location to the selected dataset. The accepted finding creates an active case. |
| Baseline run | Open the dataset’s **Evals** tab, confirm the effective model and request plan, and start the run. |
| Metrics | Open the saved result and inspect recall, labeled precision, grounding, invalid citations, case outcomes, and recorded cost. |
| Prompt change | Save an updated system prompt on the reviewer while keeping the dataset and effective model fixed. |
| Second run | Start an eval on the same dataset and inspect the new outcome. |
| Comparison | Select the two completed runs. Check that the dataset and scorer versions match and that the saved system prompt diff and metric changes are visible. |

## Verification

Run `pnpm verify:l06` from `server/` with Node.js 22 and pnpm 10. It covers location scoring, parity of the vendored eval contracts, snapshot isolation, and scripted prompt sensitivity. [L06 experiment report](../docs/experiments/l06-prompt-sensitivity.md)

The walkthrough uses the seeded PR #482, the Sample eval skill dataset, and a scripted local provider. The baseline passes 0 of 1 cases and the candidate passes 1 of 1 with the same dataset, model, and scorer. The saved comparison displays the prompt diff and recall rising from 0% to 100%. [Demo video](../docs/experiments/assets/eval-pipeline-demo.mp4) · [Run comparison screenshot](../docs/experiments/assets/eval-pipeline-comparison.png)

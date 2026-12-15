# Application specs

Follow the package that owns the observable behavior.

| Area | Starting point |
| --- | --- |
| Web routes and PR navigation | [Client PR detail](../client/specs/pr-detail.md) |
| API responses and persisted runs | [Server review runs](../server/specs/review-runs.md) |
| Model output and scoring | [Engine grounding](../reviewer-core/specs/grounding.md) |
| Browser journeys on a seeded stack | [Executable browser specs](../e2e/specs/) |

Cross-package acceptance criteria belong here. The [roadmap](../README.md#roadmap) describes planned milestones.

Use the [specification workflow](../docs/spec-creator.md) to draft new specifications in the owning folder. Cross-package specifications can link package-owned specifications for existing behavior.

- [Latest review cost on PR cards](pr-card-run-cost.md)
- [Finding icons and previews](pr-finding-previews.md)
- [Agent skills](agent-skills.md)
- [Project Context](project-context.md) · [Studio guide](../docs/project-context.md)
- [Conventions Extractor](conventions-extractor.md)
- [PR Intent Layer](intent-layer.md)
- [Smart Diff](smart-diff.md)
- [PR Blast radius](blast-radius.md)
- [Eval pipeline](eval-pipeline.md)
- [L06 eval verification and sensitivity](l06-eval-verification.md) · [Experiment report](../docs/experiments/l06-prompt-sensitivity.md)

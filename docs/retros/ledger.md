# Workflow retrospectives

| Run date | Workflow | Run key | Mode | Coverage | Input tokens | Cached input | Output tokens | Total tokens | Tool calls | Elapsed ms | Peak subagents | Next action |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 2026-12-06 | SPEC-01 Project Context implementation | c70aa4128afa5cff | deep | Observed subtotal, 9 agents with usage, one subagent turn missing usage | 96388572 | 93232896 | 232560 | 96621132 | 507 | 47392010 | 4 | Give review agents a focused handoff. Compare first-response input tokens and preserve acceptance and review coverage. |
| 2026-12-11 | Unit-testing skill evaluation | 5bb3a34b6b15a31b | deep | All three agents have observed usage and completed turns | 1028827 | 972800 | 14650 | 1043477 | 31 | 249179 | 2 | Repeat both conditions and track first-run failures, elapsed time, and regression detection. |
| 2026-12-12 | Unit-testing skill GPT-6 medium rerun | 0470d785ea7c4a00 | deep | 24 completed authoring turns. Coordinator and grader usage excluded. | 3293932 | 3178240 | 39196 | 3333128 | 153 | 480511 | 3 | Track supported matcher use in future runs alongside first-run pass rate and mutation score. |

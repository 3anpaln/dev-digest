---
name: workflow-retro
description: Review a completed agent workflow for token and cache usage, tool activity, duration, and nested-agent concurrency. Use for workflow retrospectives and for deep accounting from local Codex rollouts.
---

# Workflow retrospective

Default to the last completed task turn before this retrospective. Use explicit UTC start and end times for a multi-turn workflow. Confirm the target when the requested task cannot be identified.

## Quick mode

Use metrics and agent activity visible in the conversation or provided by the user. Keep parent-reported totals scoped to their source. Combine parent and descendant totals only when their scopes are verified and disjoint. Mark absent measurements as unknown. Offer deep mode when missing data could change a finding.

## Deep mode

Read [the deep-mode reference](references/deep.md) and run the collector. Use its sanitized output as evidence. Use a specific root thread or log directory if the current session or default log store is unavailable.

## Report and record

Show root, descendants, and combined usage with coverage, then a compact per-agent breakdown of tokens, cache reads, tool calls, and active time. Include elapsed workflow time and peak overlapping subagent turns across all depths when measured.

Prioritize concrete changes. Give each action a supporting observation and a metric to check on the next comparable run. Trim inherited context for repeated large starting inputs on bounded assignments. Preload a small shared brief when agents demonstrably retrieve the same material. Split a role when distinct bottlenecks overload it. Lower concurrency when overlap accompanies duplicate work or coordination delays and comparable runs show little wall-clock benefit. Check task quality alongside usage and duration. Use missing evidence to frame a hypothesis or a measurement to collect.

Record one summary in the project’s `docs/retros/ledger.md` for each run and mode. Use the helper described in [the ledger reference](references/ledger.md). Compare entries with similar task scope and measurement coverage. If the target is unclear or the ledger cannot be written, report that explicitly.

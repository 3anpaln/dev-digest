# Record a retrospective

Run the ledger helper from the project root. Send a single JSON object on standard input. Use the collector’s `runKey` and UTC start date in deep mode. In quick mode, reuse a known run key or derive a stable lowercase key from the conversation’s run identifier and task boundary. If those identifiers are unavailable, use a stable date and task label that identify the selected run in this project.

```sh
node .agents/skills/workflow-retro/scripts/record.mjs < retro-entry.json
```

In PowerShell, use `Get-Content -Raw retro-entry.json | node .agents/skills/workflow-retro/scripts/record.mjs`.

```json
{
  "runDate": "2026-12-06",
  "workflow": "Plan verification",
  "runKey": "2026-12-06-plan-verification",
  "mode": "quick",
  "coverage": "Partial, parent usage only",
  "inputTokens": 12500,
  "cachedInputTokens": 8700,
  "outputTokens": 500,
  "totalTokens": 13000,
  "toolCalls": null,
  "elapsedMs": null,
  "peakSubagents": null,
  "action": "Measure child usage in deep mode before changing delegation."
}
```

Use `null` for unavailable metrics. With partial coverage, include usable observed counts and identify their scope in the coverage field. Keep the workflow label and action short and free of private transcript content, full thread IDs, and full local paths. Use one entry per run and mode. The helper skips duplicates and preserves prior rows. If a writer is active, retry once it finishes.

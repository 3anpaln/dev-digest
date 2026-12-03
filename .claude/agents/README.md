# DevDigest agents

Use `researcher` for a cited answer, `planner` for a specification and implementation plan, and `implementer` for an authorized code change. Pass the request, specification path when present, and complete Development Plan to the implementer. The parent uses the resulting diff and verification report to brief separate reviewers. [Development workflow](../../docs/development-agents.md)

| Agent | Responsibility and artifacts | Configured model | Definitions |
| --- | --- | --- | --- |
| `researcher` | Answers focused repository or public-source questions. Links supporting evidence and lists material unanswered questions separately. | Claude Code uses `haiku`. Codex uses `gpt-6-luna` at high effort. | [Claude Code](researcher.md) · [Codex](../../.codex/agents/researcher.toml) · [Research workflow](../skills/researcher/SKILL.md) |
| `planner` | Takes a change request and the relevant repo context, including package guides, specs, and insights. Saves a Markdown spec in `specs/` for requested specifications or observable behavior changes. Returns its path and a Development Plan with skill paths and acceptance checks. | Host default. Neither definition pins a model. | [Claude Code](planner.md) · [Codex](../../.codex/agents/planner.toml) · [Planning workflow](../../docs/development-agents.md#planner) |
| `implementer` | Takes the authorized plan and reads its linked spec when present. Produces an in-scope patch and a Markdown Implementation Report with test results for each acceptance criterion and a reviewer handoff when relevant. | Host default. Neither definition pins a model. | [Claude Code](implementer.md) · [Codex](../../.codex/agents/implementer.toml) · [Implementation workflow](../../docs/development-agents.md#implementer) |
| `test-writer` | Adds or updates assigned tests and test-only fixtures within the allowed suite paths. Reports files changed and focused check results. | Host default. | [Claude Code](test-writer.md) · [Codex](../../.codex/agents/test-writer.toml) · [Workflow](../../docs/development-agents.md#test-writer) |
| `architecture-reviewer` | Review DevDigest ownership, dependency direction, and architectural boundaries with source evidence. | Host default. | [Claude Code](architecture-reviewer.md) · [Codex](../../.codex/agents/architecture-reviewer.toml) · [Workflow](../../docs/development-agents.md#architecture-reviewer) |
| `security-reviewer` | Reviews candidate changes for security regressions. Returns prioritized findings with source evidence, impact, and remediation. | Host default. | [Claude Code](security-reviewer.md) · [Codex](../../.codex/agents/security-reviewer.toml) · [Workflow](../../docs/development-agents.md#security-reviewer) |
| `plan-verifier` | Verify the completed DevDigest candidate against every plan item and user requirement. | Host default. | [Claude Code](plan-verifier.md) · [Codex](../../.codex/agents/plan-verifier.toml) · [Workflow](../../docs/development-agents.md#plan-verifier) |
| `doc-writer` | Document implemented DevDigest features and place guides and diagrams under docs/. | Host default. | [Claude Code](doc-writer.md) · [Codex](../../.codex/agents/doc-writer.toml) · [Workflow](../../docs/development-agents.md#doc-writer) |
| `brainstorm` | Compare viable DevDigest solution options and trade-offs before implementation planning. | Host default. | [Claude Code](brainstorm.md) · [Codex](../../.codex/agents/brainstorm.toml) · [Workflow](../../docs/development-agents.md#brainstorm) |
| `investigator` | Answer a focused repository question by tracing DevDigest code and dependencies. | Host default. | [Claude Code](investigator.md) · [Codex](../../.codex/agents/investigator.toml) · [Workflow](../../docs/development-agents.md#investigator) |
| `insight-curator` | Review DevDigest insights for duplicates and recommend where to promote reusable lessons. | Host default. | [Claude Code](insight-curator.md) · [Codex](../../.codex/agents/insight-curator.toml) · [Workflow](../../docs/development-agents.md#insight-curator) |

## Permissions

| Agent | Claude Code tools | Codex scope |
| --- | --- | --- |
| `researcher` | Read, Grep, Glob, WebSearch, WebFetch | Read-only repo inspection and public web research. Apps and permission requests are disabled in the definition. |
| `planner` | Read, Grep, Glob, Write, Edit | Repo inspection and Markdown spec edits under root `specs/`. Apps and permission requests are disabled in the definition. |
| `implementer` | Read, Grep, Glob, Edit, Write, Bash, PowerShell | Edits and local checks within the authorized plan, subject to session permissions. |
| `test-writer` | Read, Grep, Glob, Edit, Write, Bash, PowerShell | Edits assigned tests and fixtures and runs focused checks. |
| `architecture-reviewer` | Read, Grep, Glob | Read-only parent session without write-capable integrations. |
| `security-reviewer` | Read, Grep, Glob | Read-only parent session without write-capable integrations. |
| `plan-verifier` | Read, Grep, Glob | Read-only parent session without write-capable integrations. |
| `doc-writer` | Read, Grep, Glob, Edit, Write | Edits under `docs/`. |
| `brainstorm` | Read, Grep, Glob | Read-only parent session without write-capable integrations. |
| `investigator` | Read, Grep, Glob | Read-only parent session without write-capable integrations. |
| `insight-curator` | Read, Grep, Glob | Read-only parent session without write-capable integrations. |

The `specs/` restriction is in the planner prompts. Saving a spec requires a session that permits edits. Codex agents inherit the parent session's sandbox and approval policy. [Claude Code tool restrictions](https://code.claude.com/docs/en/sub-agents#restrict-which-tools-a-subagent-can-use) · [Codex sandbox and approvals](https://learn.chatgpt.com/docs/agent-configuration/subagents#approvals-and-sandbox-controls)

## Sources for planner and implementer rules

| Rule | Where it applies | Source |
| --- | --- | --- |
| Give each agent a focused role, a clear routing description, and tools suited to its job. | Both host definitions and their descriptions. | [Codex custom agents](https://learn.chatgpt.com/docs/agent-configuration/subagents#custom-agents) · [Claude Code subagents](https://code.claude.com/docs/en/sub-agents) |
| Pass the previous stage's artifact to the next agent. | The parent passes the specification and Development Plan to the implementer, then uses the implementation report for review. | [Anthropic on prompt chaining](https://www.anthropic.com/research/building-effective-agents#workflow-prompt-chaining) · [Claude Code handoffs](https://code.claude.com/docs/en/sub-agents#chain-subagents) |
| Read relevant guidance on demand and make the plan proportional to the change. | Both roles use the shared skill map. The planner uses a short plan for a small fix and adds dependency and contract detail for cross-module work. | [Agent Skills progressive disclosure](https://agentskills.io/specification#progressive-disclosure) · [OpenAI guidance on skills and prompts](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra) |
| Define observable acceptance criteria and verify outcomes with evidence. | The planner maps criteria to checks. The implementer reports actual commands and results. The smoke tests also check agent behavior. | [Write Spec skill](../../.agents/skills/write-spec/SKILL.md) · [DevDigest test guide](../../TESTING.md) · [OpenAI evaluation guidance](https://developers.openai.com/blog/eval-skills) |
| Respect repository ownership, shared contracts, and architectural boundaries. | Both roles consult applicable package guidance. The skill map calls for checking both vendored contracts and using `onion-architecture` when an ownership or dependency boundary changes. | [DevDigest instructions](../../AGENTS.md) · [Cross-package insights](../../insights.md) · [Shared skill map](../../docs/development-agents.md#shared-skill-map) |

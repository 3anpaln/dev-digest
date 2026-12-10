# DevDigest agents

Use `researcher` for a cited answer, `spec-creator` for a design-informed specification, and `implementation-planner` for a Development Plan. At plan review, the user chooses whether the parent executes the approved work directly or delegates it. For delegated implementation, pass the original request, complete plan, and any existing requirements references to `implementer`. [Development workflow](../../docs/development-agents.md)

| Agent | Responsibility and artifacts | Configured model | Definitions |
| --- | --- | --- | --- |
| `researcher` | Answers focused repository or public-source questions. Links supporting evidence and lists material unanswered questions separately. | Claude Code uses `haiku`. Codex uses `gpt-6-luna` at high effort. | [Claude Code](researcher.md) · [Codex](../../.codex/agents/researcher.toml) · [Research workflow](../skills/researcher/SKILL.md) |
| `spec-creator` | Analyzes supplied designs and repository evidence, clarifies requirements, and writes an English draft with EARS acceptance criteria in the owning specification folder. | Host default. Neither definition pins a model. | [Claude Code](spec-creator.md) · [Codex](../../.codex/agents/spec-creator.toml) · [Specification workflow](../../docs/spec-creator.md) |
| `implementation-planner` | Reviews existing requirements and repository context, clarifies decisions, and recommends an approach. Returns a Development Plan with skill paths and verification checks and asks the user to choose an execution mode at plan review. | Host default. Neither definition pins a model. | [Claude Code](implementation-planner.md) · [Codex](../../.codex/agents/implementation-planner.toml) · [Planning workflow](../../docs/development-agents.md#implementation-planner) |
| `implementer` | Takes the authorized plan and any existing requirements references. Produces an in-scope patch and a Markdown Implementation Report with test results for each acceptance criterion and a reviewer handoff when relevant. | Host default. Neither definition pins a model. | [Claude Code](implementer.md) · [Codex](../../.codex/agents/implementer.toml) · [Implementation workflow](../../docs/development-agents.md#implementer) |
| `test-writer` | On explicit request, writes and runs focused tests for an agreed behavior or regression. Returns a test patch and check evidence. | Host default. Neither definition pins a model. | [Claude Code](test-writer.md) · [Codex](../../.codex/agents/test-writer.toml) · [Testing workflow](../../docs/development-agents.md#test-writer) |
| `architecture-reviewer` | Review DevDigest ownership, dependency direction, and architectural boundaries with source evidence. | Claude Code uses `sonnet`. Codex uses `gpt-6-luna` at high effort. | [Claude Code](architecture-reviewer.md) · [Codex](../../.codex/agents/architecture-reviewer.toml) · [Workflow](../../docs/development-agents.md#architecture-reviewer) |
| `security-reviewer` | Reviews security regressions on explicit user request. Returns prioritized findings with source evidence, impact, and remediation. | Host default. | [Claude Code](security-reviewer.md) · [Codex](../../.codex/agents/security-reviewer.toml) · [Workflow](../../docs/development-agents.md#security-reviewer) |
| `plan-verifier` | Verify the completed DevDigest candidate against every plan item and user requirement. | Host default. | [Claude Code](plan-verifier.md) · [Codex](../../.codex/agents/plan-verifier.toml) · [Workflow](../../docs/development-agents.md#plan-verifier) |
| `doc-writer` | Document implemented DevDigest features and place guides and diagrams under docs/. | Host default. | [Claude Code](doc-writer.md) · [Codex](../../.codex/agents/doc-writer.toml) · [Workflow](../../docs/development-agents.md#doc-writer) |
| `brainstorm` | Compare viable DevDigest solution options and trade-offs before implementation planning. | Host default. | [Claude Code](brainstorm.md) · [Codex](../../.codex/agents/brainstorm.toml) · [Workflow](../../docs/development-agents.md#brainstorm) |
| `investigator` | Answer a focused repository question by tracing DevDigest code and dependencies. | Host default. | [Claude Code](investigator.md) · [Codex](../../.codex/agents/investigator.toml) · [Workflow](../../docs/development-agents.md#investigator) |
| `insight-curator` | Review DevDigest insights for duplicates and recommend where to promote reusable lessons. | Host default. | [Claude Code](insight-curator.md) · [Codex](../../.codex/agents/insight-curator.toml) · [Workflow](../../docs/development-agents.md#insight-curator) |

## Permissions

| Agent | Claude Code tools | Codex scope |
| --- | --- | --- |
| `researcher` | Read, Grep, Glob, WebSearch, WebFetch | Read-only repo inspection and public web research. Apps and permission requests are disabled in the definition. |
| `spec-creator` | Read, Grep, Glob, WebFetch, Write, Edit | Read-only evidence collection and Markdown writes scoped by instructions to one owning specs folder. Apps and permission requests are disabled in the definition. |
| `implementation-planner` | Read, Grep, Glob | Read-only repository inspection. Apps and permission requests are disabled in the definition. |
| `implementer` | Read, Grep, Glob, Edit, Write, Bash, PowerShell | Edits and local checks within the authorized plan, subject to session permissions. |
| `test-writer` | Read, Grep, Glob, Edit, Write, Bash, PowerShell | Local checks and edits scoped by instructions to the assigned tests and fixtures, subject to session permissions. |
| `architecture-reviewer` | Read, Grep, Glob | Read-only parent session without write-capable integrations. |
| `security-reviewer` | Read, Grep, Glob | Read-only parent session without write-capable integrations. |
| `plan-verifier` | Read, Grep, Glob | Read-only parent session without write-capable integrations. |
| `doc-writer` | Read, Grep, Glob, Edit, Write | Edits under `docs/`. |
| `brainstorm` | Read, Grep, Glob | Read-only parent session without write-capable integrations. |
| `investigator` | Read, Grep, Glob | Read-only parent session without write-capable integrations. |
| `insight-curator` | Read, Grep, Glob | Read-only parent session without write-capable integrations. |

Codex agents inherit the parent session's sandbox and approval policy. Use a read-only parent session to enforce the Implementation Planner's write boundary. [Claude Code tool restrictions](https://code.claude.com/docs/en/sub-agents#restrict-which-tools-a-subagent-can-use) · [Codex sandbox and approvals](https://learn.chatgpt.com/docs/agent-configuration/subagents#approvals-and-sandbox-controls)

## Sources for Implementation Planner and implementer rules

| Rule | Where it applies | Source |
| --- | --- | --- |
| Give each agent a focused role, a clear routing description, and tools suited to its job. | Both host definitions and their descriptions. | [Codex custom agents](https://learn.chatgpt.com/docs/agent-configuration/subagents#custom-agents) · [Claude Code subagents](https://code.claude.com/docs/en/sub-agents) |
| Pass the previous stage's artifact to the next agent. | For delegated work, the parent passes the Development Plan and existing requirements references to the implementer, then uses the implementation report for review. | [Anthropic on prompt chaining](https://www.anthropic.com/research/building-effective-agents#workflow-prompt-chaining) · [Claude Code handoffs](https://code.claude.com/docs/en/sub-agents#chain-subagents) |
| Read relevant guidance on demand and make the plan proportional to the change. | Both roles use the shared skill map. The planner uses a short plan for a small fix and adds dependency and contract detail for cross-module work. | [Agent Skills progressive disclosure](https://agentskills.io/specification#progressive-disclosure) · [OpenAI guidance on skills and prompts](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra) |
| Map requirements to observable checks and report the results. | The Implementation Planner maps requirements to checks. The executing agent reports actual commands and results. The smoke tests also check agent behavior. | [DevDigest test guide](../../TESTING.md) · [OpenAI evaluation guidance](https://developers.openai.com/blog/eval-skills) |
| Respect repository ownership, shared contracts, and architectural boundaries. | Both roles consult applicable package guidance. The skill map calls for checking both vendored contracts and using `onion-architecture` when an ownership or dependency boundary changes. | [DevDigest instructions](../../AGENTS.md) · [Cross-package insights](../../insights.md) · [Shared skill map](../../docs/development-agents.md#shared-skill-map) |

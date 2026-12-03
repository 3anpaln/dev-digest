# Local DevDigest MCP

DevDigest MCP connects a local coding chat to the DevDigest API over `stdio`. It starts reviews for imported pull requests and reads saved findings and repository conventions.

## 1. Clone and start DevDigest

Install Git, Node.js 22.23.4 or newer in the 22.x line, pnpm 10, and Docker with Compose. Use Bash, such as Git Bash on Windows. The patched Node version also satisfies the pinned Inspector's requirements. Install and sign in to Claude Code or Codex if using that client.

```sh
git clone https://github.com/3anpaln/dev-digest.git
cd dev-digest
# Check out the revision containing devdigest-mcp/ if needed.
bash scripts/dev.sh
```

The bootstrap creates local environment files from examples, installs the app's dependencies, migrates and seeds PostgreSQL, and starts the API and Studio. It leaves the MCP process for the client to launch. Keep this terminal running. In a second terminal at the repository root, check API readiness.

```sh
curl -fsS http://127.0.0.1:3001/health/ready
```

Studio is at `http://localhost:3000`. The seeded API supports the `list_agents` smoke test without provider or GitHub keys. For a live review, configure the chosen reviewer's provider in Studio or use its key in `server/.env`. Set `GITHUB_TOKEN` there if you need GitHub access to import the PR. The application owns these credentials.

## 2. Build the separate MCP process

From the second terminal, run:

```sh
bash scripts/devdigest-mcp.sh setup
```

The standalone launch command is `bash scripts/devdigest-mcp.sh launch`. It runs `node` with the absolute path to `devdigest-mcp/dist/index.js` and waits for MCP messages on stdin. Use `inspect` or `codex-add` below to let the client launch its own subprocess. For the manual client configuration examples, resolve the entry point from a terminal at the repository root:

```sh
MCP_ENTRY="$(node -p 'require("node:path").resolve("devdigest-mcp/dist/index.js").split(require("node:path").sep).join("/")')"
```

Both MCP settings are optional process environment variables. Export overrides before invoking the script. It passes them to Inspector and saves them when you register with Codex. For a manual client configuration, set overrides in the client's stdio environment.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DEVDIGEST_API_BASE_URL` | `http://127.0.0.1:3001` | Loopback HTTP origin of the DevDigest API. Match the API port if you changed it. |
| `DEVDIGEST_REVIEW_WAIT_SECONDS` | `120` | Review wait in seconds, from 1 to 900. Set the host tool timeout above this value. |

## 3. Verify in MCP Inspector

```sh
bash scripts/devdigest-mcp.sh inspect
```

Open the URL printed by Inspector. Use the supplied **STDIO** target, connect if prompted, and open **Tools**. List the tools and confirm `list_agents`, `run_agent_on_pr`, `get_findings`, `get_conventions`, and `get_blast_radius` appear. Run `list_agents` with no arguments and check that the result contains the seeded reviewer IDs, names, descriptions, configured models, and enabled flags. Disconnect to stop that MCP subprocess.

For an automated check, run the following command. It verifies all five tool names and prints the reviewer names, IDs, and models. A successful catalog check followed by a failed `list_agents` call means the MCP connection worked. Check that the seeded API is running at the configured origin.

```sh
bash scripts/devdigest-mcp.sh verify
```

With the API offline, call `get_blast_radius` with a valid repository and PR number. Expect `backend_unavailable` and instructions to check the local API.

[Inspector CLI](https://github.com/modelcontextprotocol/inspector/blob/main/clients/cli/README.md) · [Inspector web client](https://github.com/modelcontextprotocol/inspector/blob/main/clients/web/README.md)

## 4. Connect a coding client on demand

### Claude Code

Create a temporary config under the ignored `test-results/` directory from the repository root. Pass it only when starting a session that needs DevDigest.

```sh
mkdir -p test-results
node -e 'console.log(JSON.stringify({mcpServers:{devdigest:{type:"stdio",command:process.execPath,args:[process.argv[1]],timeout:150000}}},null,2))' "$MCP_ENTRY" > test-results/devdigest-mcp.json
claude --mcp-config test-results/devdigest-mcp.json
```

For a custom API origin, add an `env` object to the `devdigest` config entry. In the chat, open `/mcp` and confirm `devdigest` connected. Ask “Call DevDigest `list_agents` with no arguments and show the reviewer names and IDs.” [Claude Code MCP setup](https://code.claude.com/docs/en/mcp)

### Codex

Register DevDigest once for future Codex sessions:

```sh
bash scripts/devdigest-mcp.sh codex-add
codex
```

In the new session, open `/mcp` to see `devdigest`. Ask “Call the DevDigest `list_agents` tool with no arguments and show the reviewer names and IDs.” The returned reviewers should match the Inspector check. Codex can now launch MCP in future sessions. To remove the saved entry, run `codex mcp remove devdigest`. If you move the checkout or change the saved environment values, remove the entry and run `codex-add` again.

For a single session, pass the registration as command-line configuration:

```sh
codex -c "mcp_servers.devdigest.command='node'" \
  -c "mcp_servers.devdigest.args=['$MCP_ENTRY']" \
  -c 'mcp_servers.devdigest.tool_timeout_sec=150'
```

For a custom API origin, add `-c "mcp_servers.devdigest.env.DEVDIGEST_API_BASE_URL='http://127.0.0.1:3002'"`. With the saved registration, run `codex -c 'mcp_servers.devdigest.tool_timeout_sec=150'` for a live review at the default MCP wait. [Codex MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

## 5. Verify a review and retrieval

Use an imported PR and copy a reviewer ID from `list_agents`. Invoke `run_agent_on_pr` from Inspector or in your coding chat. Substitute the actual repository, numeric PR number, and agent UUID.

```json
{"repo":"owner/project","pr":42,"agent":"REVIEWER_UUID"}
```

In Codex, a corresponding prompt is “Use DevDigest to review imported PR 42 in owner/project using reviewer ID REVIEWER_UUID. Show the verdict, findings, and run ID.”

This call can incur a model-provider charge. For a completed review, expect `status: "done"`, a saved `verdict`, `findings`, and `run_id`. Open another client session and call `get_findings` with `{"run_id":"RUN_UUID"}` to confirm the result persists. If the wait expires, use the returned run ID to check the result later.

Completed runs can also include `usage` with separate intent and review request counts, retry reasons, token counts, and provider-reported or estimated costs. A partial summary can contain unpriced requests. Cached intent adds zero requests. When two summaries have the same intent `usage_id`, count that intent work once.

## Use in a chat

- Ask which PR reviewers are configured. `list_agents` returns IDs for use in review calls.
- Ask DevDigest to review an imported PR, for example “Review PR 42 in owner/project using the General reviewer.” `run_agent_on_pr` resolves the PR, starts one potentially billable review, and waits for the saved verdict and the first page of findings.
- Save the `run_id` to retrieve the same result with `get_findings` in another chat. Use a returned `next_cursor` with the same filters, or request one finding by its ID for detail. On a wait timeout, the review can continue in the API. If the start acknowledgment was lost, check Studio run history before retrying.
- Ask for accepted coding conventions with `get_conventions`. It reads the latest successful scan for the requested branch, which defaults to `main`. It can filter by repository-relative path or topic.
- Ask “Use DevDigest to show the blast radius for PR 42 in owner/project.” `get_blast_radius` takes `{"repo":"owner/project","pr":42}` and reads the same indexed map as the PR Overview. It returns callers with repository-relative files and line numbers, affected endpoints and scheduled jobs, and any index coverage warnings. If a result includes `next_cursor`, pass it as `cursor` with the same repository and PR number.

## Verification

Run `pnpm typecheck` and `pnpm test` from this package. The subprocess tests use the real MCP SDK and a fake loopback API. They exercise legacy and current protocol discovery, one-call review, and recovery by run ID. The catalog has a 6 KiB test limit, and the adapter bounds serialized tool results to 16 KiB.

For a host smoke test, record the host version, model, and tool loading mode. Start two fresh chats with the same workspace and unrelated prompt, with only DevDigest's enabled state changed. Compare startup input tokens when the host exposes them. Then request a review in a fresh chat and record successful tool selection and time to the first verdict. Repeat with deferred and eager loading where your host supports both. SDK discovery tests measure protocol catalog bytes. The host determines how much of that catalog reaches the model. [Claude Code tool search](https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search)

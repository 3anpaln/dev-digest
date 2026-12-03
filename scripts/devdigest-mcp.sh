#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: bash scripts/devdigest-mcp.sh {setup|launch|inspect|verify|codex-add}

  setup      Install and build the standalone MCP package
  launch     Serve MCP over stdin and stdout
  inspect    Open MCP Inspector with the DevDigest command
  verify     Check the tool catalog and call list_agents through Inspector CLI
  codex-add  Save the DevDigest MCP registration for future Codex sessions
EOF
}

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

action=${1:---help}
case "$action" in
  -h|--help) usage; exit 0 ;;
  setup|launch|inspect|verify|codex-add) ;;
  *) usage >&2; fail "Unknown command: $action" ;;
esac
[[ $# -eq 1 ]] || fail "Pass one command. Run with --help for usage."

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
command -v node >/dev/null || fail "Install Node.js 22 first."

if [[ "$action" == setup ]]; then
  pnpm=(pnpm)
  if ! command -v pnpm >/dev/null || [[ "$(pnpm --version)" != 10.* ]]; then
    pnpm=(npx --yes pnpm@10.34.9)
  fi
  "${pnpm[@]}" --dir devdigest-mcp install --frozen-lockfile
  exec "${pnpm[@]}" --dir devdigest-mcp build
fi

[[ -f devdigest-mcp/dist/index.js ]] ||
  fail "Build DevDigest MCP first with: bash scripts/devdigest-mcp.sh setup"

node_bin=$(node -p 'process.execPath.split(require("node:path").sep).join("/")')
entry=$(node -p 'require("node:path").resolve("devdigest-mcp/dist/index.js").split(require("node:path").sep).join("/")')

if [[ "$action" == launch ]]; then
  exec "$node_bin" "$entry"
fi

inspector=(npx --yes @modelcontextprotocol/inspector@2.17.0)
inspector_target=("$node_bin" "$entry")
codex_add=(codex mcp add)
for setting in DEVDIGEST_API_BASE_URL DEVDIGEST_REVIEW_WAIT_SECONDS; do
  if [[ ${!setting+x} ]]; then
    inspector_target+=(-e "$setting=${!setting}")
    codex_add+=(--env "$setting=${!setting}")
  fi
done

case "$action" in
  inspect)
    exec "${inspector[@]}" "${inspector_target[@]}"
    ;;
  verify)
    cli=("${inspector[@]}" --cli "${inspector_target[@]}" --format json)
    "${cli[@]}" --method tools/list | "$node_bin" -e '
      const { deepStrictEqual } = require("node:assert/strict");
      const { result } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      deepStrictEqual(result.tools.map(tool => tool.name).sort(), [
        "get_blast_radius", "get_conventions", "get_findings", "list_agents", "run_agent_on_pr",
      ]);
      console.log("Inspector discovered all five DevDigest tools.");
    '

    if ! result=$("${cli[@]}" --method tools/call --tool-name list_agents); then
      printf '%s\n' "$result" >&2
      api_origin=${DEVDIGEST_API_BASE_URL-http://127.0.0.1:3001}
      fail "list_agents failed. Check $api_origin and start the seeded API with: bash scripts/dev.sh"
    fi
    "$node_bin" -e '
      const { result } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      const agents = result.structuredContent?.agents;
      if (!Array.isArray(agents) || agents.length === 0) {
        console.error("Expected reviewers from list_agents. Check that the DevDigest database was seeded.");
        process.exit(1);
      }
      console.log("DevDigest reviewers:");
      for (const { name, id, model } of agents) console.log(`  ${name} (${id}) — ${model}`);
    ' <<< "$result"
    ;;
  codex-add)
    command -v codex >/dev/null || fail "Install Codex CLI first."
    registrations=$(codex mcp list --json)
    registered=$("$node_bin" -e '
      const servers = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      console.log(servers.some(server => server.name === "devdigest"));
    ' <<< "$registrations")
    if [[ "$registered" == true ]]; then
      codex mcp get devdigest
      fail "DevDigest is already registered. To change it, run 'codex mcp remove devdigest' before registering again."
    fi
    "${codex_add[@]}" devdigest -- "$node_bin" "$entry"
    codex mcp get devdigest
    ;;
esac

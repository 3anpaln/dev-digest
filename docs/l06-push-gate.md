# L06 Codex push gate

The local adapter recognizes `git push origin HEAD` in a configured repository. Codex rewrites that command to the trusted dispatcher, which tests a snapshot of the branch's committed revision and pushes that same object ID to the same branch on a configured disposable bare remote. Directly written worktree changes stay outside the snapshot. The dispatcher transfers through a fresh bare clone, so the tested checkout's local push configuration does not choose the destination. [Hook adapter](../scripts/push-gate/codex-hook.mjs) · [Dispatcher](../scripts/push-gate/gate.mjs)

| Profile | Offline checks |
| --- | --- |
| `reviewer-core` | Reviewer-core Vitest suite, up to two minutes |
| `quick` | Reviewer-core, client, and server Vitest suites, excluding `*.it.test.ts` in server, up to six minutes |

The Fastify lifecycle reference supplied the placement principle of handling the decision before the action. Codex defines the actual event and payload. An explicit denial stops a supported tool call. Errors in the hook can let the call continue, so a protected destination needs independent enforcement and an exclusive trusted path before rollout beyond a rehearsal. [Fastify lifecycle reference](../.claude/skills/fastify-best-practices/rules/hooks.md) · [Codex hook reference](https://learn.chatgpt.com/docs/hooks#pretooluse)

## Rehearsal setup

1. Build the [dependency image](../scripts/push-gate/Containerfile) with a temporary Docker build context containing only the three packages' reviewed manifests, lockfiles, and the client and server `.npmrc` files. Build with `docker build --tag devdigest-push-gate:l06 --file scripts/push-gate/Containerfile <context>`. Read its local immutable ID with `docker image inspect devdigest-push-gate:l06 --format '{{.Id}}'`. Provision a new reviewed image when dependency lockfiles change.
2. Copy `codex-hook.mjs`, `gate.mjs`, and `push.mjs` to a trusted directory outside the tested checkout. Save a `gate-config.json` beside them using the example. Set the absolute Node, Git, and Docker executables, isolated source checkout, bare destination, shell, profile, and image ID. Keep this directory and image selection outside the tested code's write permissions. [Example configuration](../scripts/push-gate/gate-config.example.json)
3. Register the [example hook](../scripts/push-gate/hooks.example.json) in the Codex configuration for the disposable session, replacing its example paths. Review the exact hook with `/hooks`. Use the selected host's normal approval for the trusted dispatcher when required. Use an isolated source checkout whose ordinary `origin` rejects writes during rehearsal.
4. Run `git push origin HEAD` from that checkout. Compare the remote ref before and after a failing check, then verify it equals the captured commit after a passing check. Create a new committed revision for each test change. Child output stays inside the runner and the command returns a fixed message.

The test container receives the snapshot as a read-only bind mount. Tests run in a private temporary copy with image-provisioned dependencies, no external network, no host credentials or Docker socket, and bounded memory, processes, and time. The runner removes its named container after exit or timeout. Git transfers the tested commit separately after the checks pass. [Container command](../scripts/push-gate/gate.mjs)

## Verification on 2026-12-15

- `node --test scripts/push-gate/gate.test.mjs` with the image ID in `PUSH_GATE_DOCKER_IMAGE` exercised both profiles with Docker. A committed failure and a timeout left the disposable ref unchanged. Tests verified that the timeout removed the container, an uncommitted edit could not alter the tested input, and an intervening branch advance could not change the object pushed. The container checks also verified the read-only mount, absent host canary, absent Docker socket, and loopback-only network. [Gate tests](../scripts/push-gate/gate.test.mjs)
- Running `quick` against a disposable clone of baseline `988454f` passed 43 reviewer-core, 98 client, and 324 server unit tests and transferred the verified commit to its disposable bare destination.
- Codex CLI 0.177.4 returned the adapter's native deny for the intentional `git push origin other` rehearsal in session `01a27a55-6c8d-7070-8d36-ecbd5d25c598`. In subsequent sessions the hook rewrote `git push origin HEAD` to the dispatcher. The Windows command policy rejected the rewritten invocation before execution. Both destination refs remained absent. The fixture's ordinary `origin` also rejected a local fallback push via its receiving policy.

Native CLI dispatch through an approved execution path, an independently enforced production destination, and an actual failed-check block during ordinary development sessions remain to be verified. The intentional rehearsal does not supply the incident required by AC-16.

# Browser suite insights

**2026-11-20** The home page redirects to the first repository returned by the API. Several flows expect that repository to contain seeded PR #482. If a flow lands on a different list in a populated development database, the isolated launcher supplies a fresh database with just the demo repository. [Home redirect](../client/src/app/page.tsx#L17) · [Boot flow](specs/01-app-boot.flow.json#L3) · [Isolated launcher](../scripts/e2e.sh#L84)

**2026-12-07** When a browser flow edits a particular skill, wait for its card to become current before changing fields that every skill displays. The default skill's attachment controls can already be enabled while navigation is pending. Verify the intended selection after reload so the assertion covers persisted state. [Selection wait](specs/11-project-context.flow.json#L53) · [Reload assertion](specs/11-project-context.flow.json#L61)

**2026-12-14** When resetting a disposable browser demo for another take, recreate the database or preserve the agent’s version counter alongside its history. Resetting the counter to `1` while version `2` remained in `agent_versions` caused the next prompt save to fail. Keeping the counter at the highest stored version let the next save append a snapshot. [Version write](../server/src/modules/agents/repository.ts#L109) · [Snapshot primary key](../server/src/db/schema/agents.ts#L48)

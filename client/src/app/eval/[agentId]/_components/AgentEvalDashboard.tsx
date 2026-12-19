"use client";

import { Button } from "@devdigest/ui";
import { AppShell } from "@/components/app-shell";
import { EvalError } from "@/components/evals/EvalDialog";
import { EvalPanel } from "@/components/evals/EvalPanel";
import { evalOwnerHref } from "@/components/evals/eval-format";
import styles from "@/components/evals/evals.module.css";
import { useAgent } from "@/lib/hooks/agents";

export function AgentEvalDashboard({ agentId }: { agentId: string }) {
  const agent = useAgent(agentId);
  const owner = { kind: "agent", id: agentId } as const;
  return <AppShell crumb={[
    { label: "Eval Dashboard", href: "/eval" },
    { label: agent.data?.name ?? "Agent Evals", href: agent.data ? evalOwnerHref(owner) : undefined },
  ]}>
    <main className={styles.panel + " " + styles.page}>
      <h1>{agent.data ? agent.data.name + " evaluations" : "Agent evaluations"}</h1>
      {agent.isPending && <p role="status">Loading agent…</p>}
      {agent.isError && <EvalError message={agent.error.message}>
        <Button type="button" onClick={() => void agent.refetch()}>Retry agent</Button>
      </EvalError>}
      {agent.isSuccess && <EvalPanel owner={owner} dashboard />}
    </main>
  </AppShell>;
}

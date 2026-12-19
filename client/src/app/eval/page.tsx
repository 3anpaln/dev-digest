"use client";

import { Button } from "@devdigest/ui";
import { AppShell } from "@/components/app-shell";
import { EvalRunTable } from "@/components/evals/EvalRunViews";
import { EvalWorkspaceGate } from "@/components/evals/EvalDialog";
import { useEvalRuns } from "@/lib/hooks/evals";
import styles from "@/components/evals/evals.module.css";
import { LiveSensitivity } from "./_components/LiveSensitivity";

export default function EvalDashboardPage() {
  return <AppShell crumb={[{ label: "Skills Lab" }, { label: "Eval Dashboard" }]}>
    <main className={styles.panel + " " + styles.page}>
      <h1>Eval Dashboard</h1>
      <EvalWorkspaceGate><LiveSensitivity /><DashboardRuns /></EvalWorkspaceGate>
    </main>
  </AppShell>;
}

function DashboardRuns() {
  const history = useEvalRuns();
  const runs = history.data?.pages.flatMap((page) => page.runs) ?? [];
  return <>
      {history.isPending && <p role="status">Loading recent evaluations…</p>}
      {history.isError && <p role="alert">{history.error.message}{" "}<Button onClick={() => void history.refetch()}>Retry</Button></p>}
      {runs.length > 0 ? <EvalRunTable runs={runs} dashboard /> : history.isSuccess && <p>No evaluation runs yet.</p>}
      {history.hasNextPage && <Button type="button" disabled={history.isFetchingNextPage}
        onClick={() => void history.fetchNextPage()}>Load more runs</Button>}
  </>;
}

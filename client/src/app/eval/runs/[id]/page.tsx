"use client";

import { useParams } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { EvalRunDetails } from "@/components/evals/EvalRunViews";
import { EvalWorkspaceGate } from "@/components/evals/EvalDialog";
import styles from "@/components/evals/evals.module.css";

export default function EvalRunPage() {
  const { id } = useParams<{ id: string }>();
  return <AppShell crumb={[{ label: "Eval Dashboard", href: "/eval" }, { label: "Evaluation run" }]}>
    <main className={styles.panel + " " + styles.page}>
      <h1>Evaluation run</h1>
      <EvalWorkspaceGate><EvalRunDetails id={id} /></EvalWorkspaceGate>
    </main>
  </AppShell>;
}

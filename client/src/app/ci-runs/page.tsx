"use client";

import React from "react";
import { AppShell } from "@/components/app-shell";
import { Badge, Button, ErrorState, Skeleton } from "@devdigest/ui";
import { api } from "@/lib/api";

type CiRun = {
  id: string; agentId: string | null; agent: string | null; ranAt: string; status: string | null;
  findings: number | null; durationMs: number | null; repo: string | null; prNumber: number | null;
  costUsd: number | null; verdict: string | null; jobUrl: string | null; githubUrl: string | null;
};
type CiRunPage = { runs: CiRun[]; total: number; page: number; page_size: number };

export default function CiRunsPage() {
  const [runs, setRuns] = React.useState<CiRun[]>([]);
  const [page, setPage] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState("");
  const loadRuns = React.useCallback(async () => {
    try {
      const result = await api.get<CiRunPage>(`/ci/runs?page=${page}`);
      setRuns(result.runs); setTotal(result.total);
    }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load CI runs."); }
    finally { setLoading(false); }
  }, [page]);
  const refresh = React.useCallback(async () => {
    setError("");
    setRefreshing(true);
    try {
      const imported = await api.post<{ imported: number; errors: string[] }>("/ci/refresh");
      if (imported.errors.length) setError(imported.errors.join("; "));
    }
    catch (e) { setError(e instanceof Error ? e.message : "Could not refresh CI runs."); }
    try {
      const result = await api.get<CiRunPage>(`/ci/runs?page=${page}`);
      setRuns(result.runs); setTotal(result.total);
    }
    catch (e) {
      setError((current) => current || (e instanceof Error ? e.message : "Could not load CI runs."));
    }
    finally { setLoading(false); setRefreshing(false); }
  }, [page]);
  React.useEffect(() => { void loadRuns(); }, [loadRuns]);
  return <AppShell crumb={[{ label: "CI Runs" }]}>
    <main style={{ padding: 28, maxWidth: 1200, margin: "0 auto" }}>
      <header style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 22 }}><div style={{ flex: 1 }}><h1 style={{ fontSize: 23, fontWeight: 700 }}>CI Runs</h1><p style={{ color: "var(--text-secondary)", marginTop: 5 }}>Verified agent reviews executed by GitHub Actions.</p></div><Button kind="secondary" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? "Refreshing…" : "↻ Refresh"}</Button></header>
      {loading ? <Skeleton height={220} /> : error && runs.length === 0 ? <ErrorState title="Couldn’t load CI runs" body={error} onRetry={() => void refresh()} /> : runs.length === 0 ? <section style={{ textAlign: "center", padding: "72px 20px", border: "1px dashed var(--border)", borderRadius: 12 }}><h2 style={{ fontSize: 18, fontWeight: 650 }}>No CI runs yet</h2><p style={{ color: "var(--text-secondary)", marginTop: 7 }}>Once you export an agent to CI, verified automated reviews will appear here.</p></section> : <div style={{ overflowX: "auto", border: "1px solid var(--border)", borderRadius: 12 }}><table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left" }}><thead><tr>{["Repository", "PR", "Agent", "Verdict", "Findings", "Cost", "Duration", "Job"].map((name) => <th key={name} style={{ padding: 13, borderBottom: "1px solid var(--border)", color: "var(--text-secondary)", fontSize: 12 }}>{name}</th>)}</tr></thead><tbody>{runs.map((run) => <tr key={run.id}><td style={{ padding: 13, borderBottom: "1px solid var(--border)", fontFamily: "monospace" }}>{run.repo ?? "—"}</td><td style={{ padding: 13, borderBottom: "1px solid var(--border)" }}>{run.prNumber ? `#${run.prNumber}` : "—"}</td><td style={{ padding: 13, borderBottom: "1px solid var(--border)" }}>{run.agent ?? "—"}</td><td style={{ padding: 13, borderBottom: "1px solid var(--border)" }}><Badge color={run.status === "failed" ? "var(--danger)" : "var(--success)"}>{run.verdict ?? run.status ?? "—"}</Badge></td><td style={{ padding: 13, borderBottom: "1px solid var(--border)" }}>{run.findings ?? "—"}</td><td style={{ padding: 13, borderBottom: "1px solid var(--border)" }}>{run.costUsd == null ? "—" : `$${run.costUsd.toFixed(3)}`}</td><td style={{ padding: 13, borderBottom: "1px solid var(--border)" }}>{run.durationMs == null ? "—" : `${(run.durationMs / 1000).toFixed(1)}s`}</td><td style={{ padding: 13, borderBottom: "1px solid var(--border)" }}>{run.jobUrl || run.githubUrl ? <a href={run.jobUrl ?? run.githubUrl!} target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>Open job ↗</a> : "—"}</td></tr>)}</tbody></table></div>}
      {error && runs.length > 0 && <p role="alert" style={{ color: "var(--danger)", marginTop: 12 }}>Refresh failed: {error}. Existing rows are still shown.</p>}
      {total > 25 && <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 12, marginTop: 14 }}><span style={{ color: "var(--text-secondary)" }}>Page {page} of {Math.ceil(total / 25)}</span><Button kind="secondary" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</Button><Button kind="secondary" disabled={page >= Math.ceil(total / 25)} onClick={() => setPage((value) => value + 1)}>Next</Button></div>}
    </main>
  </AppShell>;
}

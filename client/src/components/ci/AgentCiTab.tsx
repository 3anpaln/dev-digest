"use client";

import React from "react";
import Link from "next/link";
import type { Agent, Repo } from "@devdigest/shared";
import { Badge, Button } from "@devdigest/ui";
import { api, API_BASE } from "@/lib/api";
import { useRepos } from "@/lib/hooks";
import { useUpdateAgent } from "@/lib/hooks/agents";

type Installation = { id: string; repo: string; status: string; workflowVersion: string; prUrl: string | null; installedAt: string; triggers: string; postAs: "github_review" | "pr_comment" | "none"; workflowYaml: string | null };
type ExportFile = { path: string; contents: string; editable: boolean };
type ExportResponse = { files: ExportFile[]; bundle_revision?: string; pr_url?: string | null; installation?: Installation };
type CiRunPage = { runs: Array<{ id: string; repo: string | null; prNumber: number | null; verdict: string | null; status: string | null; ranAt: string; jobUrl: string | null; findings: number | null }>; total: number };
type Props = { agent: Agent };

const gates = ["never", "critical", "warning", "any"] as const;
const card: React.CSSProperties = { background: "var(--bg-surface)", border: "1px solid var(--border)", borderRadius: 10, padding: 16 };
const control: React.CSSProperties = { background: "var(--bg-primary)", border: "1px solid var(--border)", color: "var(--text-primary)", borderRadius: 7, padding: "9px 11px" };

export function AgentCiTab({ agent }: Props) {
  const { data: installations = [], refetch } = useInstallations(agent.id);
  const [history, setHistory] = React.useState<CiRunPage["runs"]>([]);
  const loadHistory = React.useCallback(async () => {
    const result = await api.get<CiRunPage>(`/ci/runs?agent_id=${agent.id}`);
    setHistory(result.runs.slice(0, 5));
  }, [agent.id]);
  React.useEffect(() => { void loadHistory().catch(() => setHistory([])); }, [loadHistory]);
  const update = useUpdateAgent();
  const [wizard, setWizard] = React.useState(false);
  const [wizardRepo, setWizardRepo] = React.useState<string | undefined>();
  const [wizardSettings, setWizardSettings] = React.useState<Installation | undefined>();
  return <div style={{ maxWidth: 960, margin: "0 auto", padding: 24, display: "grid", gap: 18 }}>
    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
      <div style={{ flex: 1 }}><h2 style={{ fontSize: 20, fontWeight: 700 }}>CI deployment</h2><p style={{ color: "var(--text-secondary)", marginTop: 5 }}>Run this agent on pull requests in a repository you choose.</p></div>
      <Button kind="secondary" disabled={agent.provider !== "openrouter"} onClick={() => { setWizardRepo(undefined); setWizardSettings(undefined); setWizard(true); }}>＋ Add to CI</Button>
    </div>
    {agent.provider !== "openrouter" && <p>Choose OpenRouter and a model in the agent settings to export this agent to CI.</p>}
    <section style={card}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}><h3 style={{ fontWeight: 650, flex: 1 }}>Installations</h3><span style={{ color: "var(--text-muted)" }}>Workflow v1</span></div>
      {installations.length === 0 ? <p style={{ color: "var(--text-secondary)" }}>This agent has not been exported to a repository yet.</p> : installations.map((item) => <div key={item.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 0", borderTop: "1px solid var(--border)" }}>
        <span style={{ flex: 1, fontFamily: "monospace" }}>{item.repo}</span><Badge color={item.status === "installed" ? "var(--success)" : "var(--warning)"}>{item.status.replace("_", " ")}</Badge>
        {item.prUrl && <a href={item.prUrl} target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>View PR ↗</a>}
        <Button kind="secondary" size="sm" disabled={agent.provider !== "openrouter"} onClick={() => { setWizardRepo(item.repo); setWizardSettings(item); setWizard(true); }}>Update CI config</Button>
        <span style={{ color: "var(--text-muted)" }}>{new Date(item.installedAt).toLocaleDateString()}</span>
      </div>)}
    </section>
    <section style={{ ...card, display: "flex", alignItems: "center", gap: 14 }}>
      <div style={{ flex: 1 }}><h3 style={{ fontWeight: 650 }}>Fail CI on</h3><p style={{ color: "var(--text-secondary)", marginTop: 4 }}>Select the minimum finding severity that fails the workflow check.</p></div>
      <select aria-label="Fail CI on" value={agent.ci_fail_on} onChange={(e) => update.mutate({ id: agent.id, patch: { ci_fail_on: e.target.value as Agent["ci_fail_on"] } })} style={control}>
        {gates.map((gate) => <option value={gate} key={gate}>{gate === "never" ? "Never" : gate[0]!.toUpperCase() + gate.slice(1)}</option>)}
      </select>
    </section>
    <section style={card}><div style={{ display: "flex", alignItems: "center" }}><h3 style={{ fontWeight: 650, flex: 1 }}>Recent CI runs</h3><Link href="/ci-runs" style={{ color: "var(--accent)" }}>View all →</Link></div>
      {history.length === 0 ? <p style={{ color: "var(--text-secondary)", marginTop: 10 }}>No imported CI runs yet.</p> : history.map((run) => <div key={run.id} style={{ display: "flex", gap: 12, alignItems: "center", borderTop: "1px solid var(--border)", padding: "10px 0" }}><span style={{ flex: 1 }}>{run.repo ?? "Repository"} {run.prNumber ? `#${run.prNumber}` : ""}</span><Badge color={run.status === "failed" ? "var(--danger)" : "var(--success)"}>{run.verdict ?? run.status ?? "—"}</Badge><span>{run.findings ?? "—"} findings</span><span style={{ color: "var(--text-muted)" }}>{new Date(run.ranAt).toLocaleDateString()}</span>{run.jobUrl && <a href={run.jobUrl} target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>Job ↗</a>}</div>)}
      <Button kind="secondary" size="sm" onClick={() => void api.post(`/agents/${agent.id}/ci/refresh`).then(loadHistory)}>Refresh history</Button></section>
    {wizard && <ExportWizard agent={agent} initialRepoName={wizardRepo} initialSettings={wizardSettings} onClose={() => setWizard(false)} onInstalled={() => { void refetch(); }} />}
  </div>;
}

function useInstallations(agentId: string) {
  const [data, setData] = React.useState<Installation[]>([]);
  const refetch = React.useCallback(async () => setData(await api.get<Installation[]>(`/agents/${agentId}/ci`)), [agentId]);
  React.useEffect(() => { void refetch().catch(() => setData([])); }, [refetch]);
  return { data, refetch };
}

function ExportWizard({ agent, initialRepoName, initialSettings, onClose, onInstalled }: { agent: Agent; initialRepoName?: string; initialSettings?: Installation; onClose: () => void; onInstalled: () => void }) {
  const { data: repos = [] } = useRepos();
  const [step, setStep] = React.useState(0);
  const [repoId, setRepoId] = React.useState("");
  const [triggers, setTriggers] = React.useState<string[]>(initialSettings?.triggers.split(",") ?? ["opened", "synchronize"]);
  const [postAs, setPostAs] = React.useState<"github_review" | "pr_comment" | "none">(initialSettings?.postAs ?? "github_review");
  const [bundleRevision, setBundleRevision] = React.useState<string>();
  const [files, setFiles] = React.useState<ExportFile[]>([]);
  const [workflow, setWorkflow] = React.useState(initialSettings?.workflowYaml ?? "");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [prUrl, setPrUrl] = React.useState("");
  const [selectedFile, setSelectedFile] = React.useState("");
  const repo = repos.find((r: Repo) => r.id === repoId);
  React.useEffect(() => {
    if (initialRepoName) {
      const selected = repos.find((item: Repo) => item.full_name === initialRepoName);
      if (selected) setRepoId(selected.id);
    }
  }, [initialRepoName, repos]);
  const steps = ["Target", "Preview", "Configure", "Install"];

  async function generate(regenerate = false): Promise<boolean> {
    if (!repoId) { setError("Choose a repository in the workspace first."); return false; }
    setBusy(true); setError("");
    try {
      const result = await api.post<ExportResponse>(`/agents/${agent.id}/ci/export`, { repo_id: repoId, triggers, post_as: postAs, ...(!regenerate && workflow ? { workflow } : {}) });
      setFiles(result.files);
      setBundleRevision(result.bundle_revision);
      const nextWorkflow = result.files.find((f) => f.path === ".github/workflows/devdigest-review.yml")?.contents ?? "";
      setWorkflow(nextWorkflow);
      setSelectedFile(result.files[0]?.path ?? "");
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : "Could not generate export files."); return false; }
    finally { setBusy(false); }
  }

  async function install(delivery: "pr" | "zip") {
    if (delivery === "zip") {
      setBusy(true); setError("");
      try {
        const response = await fetch(`${API_BASE}/agents/${agent.id}/ci/export`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo_id: repoId, delivery: "zip", triggers, post_as: postAs, workflow, bundle_revision: bundleRevision }) });
        if (!response.ok) {
          const result = await response.json().catch(() => null);
          throw new Error(result?.error?.message ?? `ZIP download failed (${response.status})`);
        }
        const url = URL.createObjectURL(await response.blob()); const a = document.createElement("a"); a.href = url; a.download = "devdigest-ci.zip"; a.click(); URL.revokeObjectURL(url);
        onInstalled(); onClose();
      } catch (e) { setError(e instanceof Error ? e.message : "Could not download ZIP."); }
      finally { setBusy(false); }
      return;
    }
    setBusy(true); setError("");
    try {
      const result = await api.post<ExportResponse>(`/agents/${agent.id}/ci/export`, { repo_id: repoId, delivery: "pr", triggers, post_as: postAs, workflow, bundle_revision: bundleRevision });
      setPrUrl(result.pr_url ?? ""); onInstalled();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not open installation PR."); }
    finally { setBusy(false); }
  }

  const selected = files.find((file) => file.path === selectedFile);
  return <div role="dialog" aria-modal="true" aria-labelledby="ci-wizard-title" style={{ position: "fixed", inset: 0, zIndex: 100, background: "rgba(0,0,0,.72)", display: "grid", placeItems: "center", padding: 18 }}>
    <div style={{ width: "min(860px, 96vw)", maxHeight: "92vh", overflow: "auto", background: "var(--bg-surface)", border: "1px solid var(--border)", borderRadius: 16, boxShadow: "0 24px 80px #0008" }}>
      <header style={{ padding: "20px 24px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center" }}><div style={{ flex: 1 }}><h2 id="ci-wizard-title" style={{ fontSize: 19, fontWeight: 700 }}>Export to CI</h2><p style={{ color: "var(--text-secondary)", marginTop: 4 }}>Run {agent.name} automatically on pull requests</p></div><button onClick={onClose} aria-label="Close" style={{ ...control, padding: "4px 9px" }}>×</button></header>
      <div style={{ display: "flex", gap: 8, padding: "16px 24px", borderBottom: "1px solid var(--border)" }}>{steps.map((label, i) => <div key={label} style={{ flex: 1, color: step === i ? "var(--accent)" : i < step ? "var(--success)" : "var(--text-muted)" }}>{i + 1}. {label}</div>)}</div>
      <div style={{ minHeight: 330, padding: 24 }}>
        {step === 0 && <div style={{ display: "grid", gap: 14 }}><label>Target repository<select autoFocus value={repoId} onChange={(e) => setRepoId(e.target.value)} style={{ ...control, display: "block", width: "100%", marginTop: 8 }}><option value="">Choose a connected repository</option>{repos.map((item: Repo) => <option key={item.id} value={item.id}>{item.full_name}</option>)}</select></label><div style={{ ...card, borderColor: "var(--accent)" }}><strong>GitHub Actions</strong><Badge color="var(--accent)">recommended</Badge><p style={{ color: "var(--text-secondary)", marginTop: 7 }}>Runs on pull request events in the selected repository.</p></div></div>}
        {step === 1 && <div style={{ display: "grid", gridTemplateColumns: "250px 1fr", height: 350, border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}><div style={{ overflow: "auto", padding: 10, borderRight: "1px solid var(--border)" }}><small style={{ color: "var(--text-muted)" }}>FILES TO CREATE</small>{files.map((file) => <button key={file.path} onClick={() => setSelectedFile(file.path)} style={{ ...control, display: "block", width: "100%", textAlign: "left", marginTop: 8, overflowWrap: "anywhere", background: selectedFile === file.path ? "var(--bg-hover)" : undefined }}>{file.path}{file.editable ? " · editable" : ""}</button>)}</div><div style={{ minWidth: 0, display: "flex", flexDirection: "column" }}><div style={{ padding: 10, borderBottom: "1px solid var(--border)", fontFamily: "monospace" }}>{selectedFile}</div>{selected?.editable ? <textarea aria-label="Edit workflow YAML" value={workflow} onChange={(e) => { setWorkflow(e.target.value); setFiles((current) => current.map((file) => file.path === selectedFile ? { ...file, contents: e.target.value } : file)); }} spellCheck={false} style={{ ...control, border: 0, borderRadius: 0, flex: 1, resize: "none", fontFamily: "monospace", fontSize: 12 }} /> : <pre style={{ margin: 0, padding: 14, overflow: "auto", whiteSpace: "pre-wrap", flex: 1, fontSize: 12 }}>{selected?.contents ?? ""}</pre>}</div></div>}
        {step === 2 && <div style={{ display: "grid", gap: 20 }}><fieldset style={{ border: 0, padding: 0 }}><legend style={{ marginBottom: 8 }}>Trigger</legend>{["opened", "synchronize", "reopened"].map((event) => <label key={event} style={{ marginRight: 14 }}><input type="checkbox" checked={triggers.includes(event)} disabled={event === "opened" || event === "synchronize"} onChange={(e) => { const next = e.target.checked ? [...triggers, event] : triggers.filter((v) => v !== event); setTriggers(next); setWorkflow((current) => current.replace(/types: \[[^\]]+\]/, `types: [${next.join(", ")}]`)); }} /> pull_request:{event}</label>)}</fieldset><label>Post results as<select value={postAs} onChange={(e) => { const mode = e.target.value as typeof postAs; setPostAs(mode); setWorkflow((current) => current.replace(/DEVDIGEST_POST_AS: .*/, `DEVDIGEST_POST_AS: ${mode}`)); }} style={{ ...control, display: "block", width: "100%", marginTop: 8 }}><option value="github_review">GitHub review (recommended)</option><option value="pr_comment">PR comment</option><option value="none">None (exit code only)</option></select></label><p style={{ color: "var(--text-secondary)" }}>Add <code>OPENROUTER_API_KEY</code> to this repository’s Actions secrets before the workflow runs. GITHUB_TOKEN is provided automatically.</p><label>Workflow YAML<textarea value={workflow} onChange={(e) => setWorkflow(e.target.value)} spellCheck={false} style={{ ...control, display: "block", width: "100%", minHeight: 150, marginTop: 8, fontFamily: "monospace", fontSize: 12 }} /></label><p style={{ ...card, color: "var(--text-secondary)" }}>To block merges, select a Fail CI on policy and configure this workflow check as a required status check in GitHub branch protection.</p></div>}
        {step === 3 && <div style={{ display: "grid", gap: 12 }}><button onClick={() => void install("pr")} disabled={busy} style={{ ...card, textAlign: "left", cursor: "pointer", borderColor: "var(--accent)" }}><strong>Open a PR with these files</strong><p style={{ color: "var(--text-secondary)", marginTop: 7 }}>Creates or updates the devdigest/ci branch and opens a PR into {repo?.default_branch ?? "the default branch"}.</p></button><button onClick={() => void install("zip")} disabled={busy} style={{ ...card, textAlign: "left", cursor: "pointer" }}><strong>Copy files as a ZIP</strong><p style={{ color: "var(--text-secondary)", marginTop: 7 }}>Download the same generated bundle and add it manually.</p></button>{prUrl && <p>PR opened: <a href={prUrl} target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>{prUrl}</a></p>}</div>}
        {error && <p role="alert" style={{ color: "var(--danger)", marginTop: 14 }}>{error}</p>}
      </div>
      <footer style={{ padding: "14px 24px", borderTop: "1px solid var(--border)", display: "flex", justifyContent: "space-between" }}><Button kind="secondary" disabled={step === 0 || busy} onClick={() => setStep((current) => current - 1)}>← Back</Button>{workflow && (step === 0 || step === 2) && <Button kind="secondary" disabled={busy} onClick={async () => { if (await generate(true) && step === 0) setStep(1); }}>Regenerate workflow</Button>}{step < 3 ? <Button kind="primary" disabled={busy} onClick={async () => { if (step === 0 && !await generate()) return; setStep((current) => current + 1); }}>{busy ? "Generating…" : "Continue →"}</Button> : <Button kind="secondary" onClick={onClose}>Close</Button>}</footer>
    </div>
  </div>;
}

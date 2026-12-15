"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@devdigest/ui";
import type { EvalDatasetOwner, EvalDatasetRunSummary } from "@devdigest/shared";
import { evalBusy, useEvalCases, useEvalReviewers, useEvalRuns } from "@/lib/hooks/evals";
import { EvalCaseEditor } from "./EvalCaseEditor";
import { EvalDialog, EvalWorkspaceGate } from "./EvalDialog";
import { EvalRunDialog } from "./EvalRunDialog";
import { CompareEvalRuns, EvalRunDetails, EvalRunTable, Metrics } from "./EvalRunViews";
import { evalLocation, expectationLabel } from "./eval-format";
import styles from "./evals.module.css";

export function EvalPanel({ owner, dashboard = false }: { owner: EvalDatasetOwner; dashboard?: boolean }) {
  return <EvalWorkspaceGate>
    <OwnerEvals key={owner.kind + ":" + owner.id} owner={owner} dashboard={dashboard} />
  </EvalWorkspaceGate>;
}

function OwnerEvals({ owner, dashboard }: { owner: EvalDatasetOwner; dashboard: boolean }) {
  const qc = useQueryClient();
  const history = useEvalRuns(owner);
  const runs = history.data?.pages.flatMap((page) => page.runs) ?? [];
  const active = runs.some(evalBusy);
  const mostRecent = runs[0];
  const lastCompleted = runs.find(({ status }) => status === "completed");
  const cases = useEvalCases(owner, active);
  useEffect(() => {
    if (mostRecent?.status === "completed") {
      void qc.invalidateQueries({ predicate: ({ queryKey }) =>
        queryKey[0] === "eval" && queryKey[2] === "cases" &&
          (queryKey[3] as EvalDatasetOwner | undefined)?.id === owner.id });
    }
  }, [mostRecent?.status, mostRecent?.id, owner.id, qc]);
  const reviewers = useEvalReviewers(owner.kind === "skill" ? owner.id : undefined);
  const [chosenAgent, setAgent] = useState("");
  const agentId = owner.kind === "agent" ? owner.id
    : reviewers.data?.find(({ id }) => id === chosenAgent)?.id ?? reviewers.data?.[0]?.id;
  const [caseDialog, setCase] = useState<{ id?: string }>();
  const [runDialog, setRun] = useState<{ baseline?: EvalDatasetRunSummary }>();
  const [detail, setDetail] = useState<string>();
  const [selected, select] = useState<string[]>([]);
  const [compare, setCompare] = useState(false);
  const pair = runs.filter(({ id, status }) => status === "completed" && selected.includes(id))
    .sort((a, b) => (a.startedAt ?? a.createdAt).localeCompare(b.startedAt ?? b.createdAt) || a.id.localeCompare(b.id));

  return <section className={styles.panel} aria-label="Evals">
    <div className={styles.heading}>
      <h2>{dashboard ? "Run history" : "Evals"}</h2>
      <div className={styles.actions}>
        {owner.kind === "skill" && reviewers.data && reviewers.data.length > 0 && <label>Reviewer{" "}
          <select value={agentId} onChange={({ target }) => setAgent(target.value)}>
            {reviewers.data.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>}
        {owner.kind === "skill" && <Button type="button" size="sm" icon="Plus" onClick={() => setCase({})}>New case</Button>}
        {owner.kind === "agent" && !dashboard &&
          <Link className={styles.dashboardLink} href={"/eval/" + owner.id}>View full dashboard</Link>}
        <Button type="button" kind="primary" size="sm" icon="Play" disabled={!agentId || active || !cases.data?.some(({ state }) => state === "active")}
          onClick={() => setRun({})}>{owner.kind === "agent" ? "Run all evals" : "Run evals"}</Button>
      </div>
    </div>
    {owner.kind === "skill" && reviewers.isSuccess && !reviewers.data.length && <p role="status">Link this enabled skill to a reviewer to run its dataset.</p>}
    {owner.kind === "skill" && reviewers.isError && <p role="alert">{reviewers.error.message}{" "}
      <Button onClick={() => void reviewers.refetch()}>Retry</Button></p>}
    {active && <p role="status">An evaluation is queued or running.</p>}
    <Metrics value={lastCompleted?.metrics} />
    {!dashboard && <section className={styles.stack} aria-label="Eval cases">
      <h3>Eval cases</h3>
      {cases.isPending && <p role="status">Loading cases…</p>}
      {cases.isError && <p role="alert">{cases.error.message}{" "}<Button onClick={() => void cases.refetch()}>Retry</Button></p>}
      {cases.data?.length === 0 && <p className={styles.muted}>No evaluation cases yet.</p>}
      <ul className={styles.list}>{cases.data?.map((item) => <li key={item.id} className={styles.row}>
        <div><strong>{item.name}</strong>
          <p className={styles.muted}>{item.state} · r{item.revision}
            {item.state !== "legacy" && " · " + (item.latest?.revision === item.revision
              ? (item.latest.passed ? "Passed" : "Failed") : "Unrun")}</p>
          {item.latest && item.latest.revision !== item.revision && <p className={styles.muted}>
            Earlier result (r{item.latest.revision}): {item.latest.passed ? "Passed" : "Failed"}
          </p>}
          {item.expectation && <p className={styles.mono}>{expectationLabel(item.expectation.kind)} · {evalLocation(item.expectation)}</p>}
        </div>
        <Button type="button" size="sm" onClick={() => setCase({ id: item.id })}>
          {item.state === "draft" ? "Review draft" : "Open case"}
        </Button>
      </li>)}</ul>
    </section>}
    {dashboard && cases.isError && <p role="alert">{cases.error.message}{" "}
      <Button onClick={() => void cases.refetch()}>Retry cases</Button></p>}
    {dashboard && cases.isSuccess && !cases.data.some(({ state }) => state === "active") &&
      <p className={styles.muted}>No active cases. Add or confirm cases in the agent’s Evals tab.</p>}
    <section className={styles.stack} aria-label="Run history">
      {history.isPending && <p role="status">Loading run history…</p>}
      {history.isError && <p role="alert">{history.error.message}{" "}<Button onClick={() => void history.refetch()}>Retry</Button></p>}
      {runs.length > 0 ? <>
        <div className={styles.actions}><Button type="button" size="sm" disabled={pair.length !== 2} onClick={() => setCompare(true)}>
          Compare selected runs
        </Button></div>
        <EvalRunTable runs={runs} selected={selected} onOpen={setDetail}
          onToggle={(id) => select((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])} />
        {history.hasNextPage && <Button type="button" disabled={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}>Load more runs</Button>}
      </> : history.isSuccess && <p className={styles.muted}>No evaluation runs yet.</p>}
    </section>
    {caseDialog && <EvalCaseEditor owner={owner} caseId={caseDialog.id} onClose={() => setCase(undefined)} />}
    {runDialog && agentId && <EvalRunDialog agentId={agentId} owner={owner} baseline={runDialog.baseline}
      onClose={() => setRun(undefined)} onStarted={(id) => { setRun(undefined); setDetail(id); }} />}
    {detail && <EvalDialog title="Evaluation run" onClose={() => setDetail(undefined)}><EvalRunDetails id={detail} /></EvalDialog>}
    {compare && pair.length === 2 && <CompareEvalRuns before={pair[0]!.id} after={pair[1]!.id} onClose={() => setCompare(false)}
      onReplay={agentId && !active ? (baseline) => { setCompare(false); setRun({ baseline }); } : undefined} />}
  </section>;
}

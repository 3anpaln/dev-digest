"use client";

import Link from "next/link";
import type { EvalDatasetRunDetail, EvalDatasetRunSummary, EvalMetrics } from "@devdigest/shared";
import { Button } from "@devdigest/ui";
import { useEvalRun } from "@/lib/hooks/evals";
import { EvalDialog, EvalError } from "./EvalDialog";
import { evalCost, evalLocation, evalOwnerHref, evalRate, evalTime, evalVersion, expectationLabel, usd } from "./eval-format";
import styles from "./evals.module.css";

export function Metrics({ value }: { value: EvalMetrics | null | undefined }) {
  return <>
    <dl className={styles.metrics}>
      <div className={styles.card}><dt>Recall</dt><dd>{evalRate(value?.recall)}</dd></div>
      <div className={styles.card}><dt>Labeled precision</dt><dd>{evalRate(value?.precision)}</dd></div>
      <div className={styles.card}><dt>Grounding pass rate</dt><dd>{evalRate(value?.grounding)}</dd></div>
      <div className={styles.card}><dt>Invalid citations</dt><dd>{value?.dropped ?? "—"}</dd></div>
      <div className={styles.card}><dt>Unjudged</dt><dd>{value?.unjudged ?? "—"}</dd></div>
      <div className={styles.card}><dt>Cases passed</dt><dd>{value ? value.casesPassed + "/" + value.casesScored : "—"}</dd></div>
    </dl>
    <details className={styles.muted}>
      <summary>How are metrics scored?</summary>
      <p>Location recall counts required findings matched by the same file and overlapping lines. Review the actual finding to assess its explanation. Labeled precision uses matched findings and forbidden hits. Unjudged findings sit outside that calculation.</p>
    </details>
  </>;
}

function Configuration({ run }: { run: EvalDatasetRunSummary }) {
  const config = run.configuration;
  return <div className={styles.stack}>
    <p>{run.status} · {evalTime(run.startedAt ?? run.createdAt)} · {evalCost(run)}</p>
    <dl className={styles.metrics}>
      <div><dt>Reviewer</dt><dd>{config.agentName}</dd></div>
      <div><dt>Effective model</dt><dd className={styles.mono}>{config.model.provider}/{config.model.model}</dd></div>
      <div><dt>Config / prompt</dt><dd title={config.fingerprint}>v{config.agentVersion} / {evalVersion(config.promptVersion)}</dd></div>
      <div><dt>Dataset version</dt><dd title={run.datasetVersion}>{evalVersion(run.datasetVersion)}</dd></div>
      <div><dt>Scorer version</dt><dd>{run.scorerVersion}</dd></div>
      <div><dt>Attempts</dt><dd>{run.attempts}/{run.maxAttempts}</dd></div>
    </dl>
    <p className={styles.muted}>{config.strategy} · Retries {config.allowRetry ? "allowed" : "off"}
      {config.skills.length ? " · " + config.skills.map(({ name, version }) => name + " v" + version).join(", ") : ""}</p>
    {run.unsettledAttempts > 0 && <p className={styles.muted}>
      Attempts awaiting confirmation: {run.unsettledAttempts}
    </p>}
  </div>;
}

function EvalRunResults({ run }: { run: EvalDatasetRunDetail }) {
  return <div className={styles.stack}>
    <Configuration run={run} />
    {run.failure && <p role="alert">{run.failure}</p>}
    <Metrics value={run.metrics} />
    <details><summary>Saved system prompt</summary><pre className={styles.code}>{run.systemPrompt}</pre></details>
    {run.results.length > 0 && <section className={styles.stack}>
      <h3>Case outcomes</h3>
      {run.results.flatMap((input) => input.outcomes.map((item) => <details className={styles.card} key={item.caseId}>
        <summary>{item.passed ? "Passed" : "Failed"} · {item.name} <small>r{item.revision}</small></summary>
        <div className={styles.grid}>
          <div><strong>Expected</strong><p>{expectationLabel(item.expectation.kind)}</p>
            <p className={styles.mono}>{evalLocation(item.expectation)}</p></div>
          <div><strong>Actual</strong>
            {item.actual.length ? item.actual.map((finding, index) => <div key={finding.id + index}>
              <p>{finding.title}</p><p className={styles.mono}>{finding.file}:{finding.start_line}–{finding.end_line}</p>
              <p>{finding.rationale}</p>
            </div>) : <p>No matching finding.</p>}
          </div>
        </div>
      </details>))}
    </section>}
    {run.results.some(({ dropped }) => dropped.length) && <details>
      <summary>Invalid citation evidence</summary>
      <ul>{run.results.flatMap(({ inputId, dropped }) => dropped.map(({ finding, reason }, index) =>
        <li key={inputId + index}>{finding.title} · {reason}</li>))}</ul>
    </details>}
  </div>;
}

export function EvalRunDetails({ id }: { id: string }) {
  const query = useEvalRun(id);
  if (query.isPending) return <p role="status">Loading run…</p>;
  if (query.isError) return <EvalError message={query.error.message}>
    <Button type="button" onClick={() => void query.refetch()}>Retry</Button>
  </EvalError>;
  return <EvalRunResults run={query.data} />;
}

export function EvalRunTable({ runs, dashboard = false, selected = [], onToggle, onOpen }: {
  runs: EvalDatasetRunSummary[]; dashboard?: boolean; selected?: string[];
  onToggle?: (runId: string) => void; onOpen?: (runId: string) => void;
}) {
  return <div className={styles.scroller}><table className={styles.table}>
    <caption>{dashboard ? "Recent workspace eval runs" : "Run history"}</caption>
    <thead><tr>
      {onToggle && <th scope="col">Compare</th>}
      {dashboard && <th scope="col">Dataset owner</th>}
      <th scope="col">Run</th><th scope="col">Status</th><th scope="col">Model</th>
      <th scope="col">Recall</th><th scope="col">Precision</th><th scope="col">Grounding</th>
      <th scope="col">Invalid</th><th scope="col">Dataset</th><th scope="col">Cost</th>
      {!dashboard && <th scope="col">Trials (scored inputs)</th>}
    </tr></thead>
    <tbody>{runs.map((run) => <tr key={run.id}>
      {onToggle && <td>{run.status === "completed" && <input type="checkbox"
        aria-label={"Select run " + evalTime(run.createdAt) + " " + run.id.slice(0, 6)}
        checked={selected.includes(run.id)} disabled={selected.length === 2 && !selected.includes(run.id)}
        onChange={() => onToggle(run.id)} />}</td>}
      {dashboard && <td><Link href={evalOwnerHref(run.owner)}>{run.ownerName}</Link><br /><small>{run.owner.kind}</small></td>}
      <td>{onOpen ? <Button type="button" kind="ghost" size="sm" onClick={() => onOpen(run.id)}>{evalTime(run.createdAt)}</Button>
        : <Link href={"/eval/runs/" + run.id}>{evalTime(run.createdAt)}</Link>}
        {(dashboard || run.owner.kind === "skill") && <div className={styles.muted}>{run.configuration.agentName}</div>}</td>
      <td>{run.status}</td>
      <td>{run.configuration.model.provider}/{run.configuration.model.model}<br />
        <small title={run.configuration.fingerprint}>Agent v{run.configuration.agentVersion}</small>
        {" · "}<small title={run.configuration.promptVersion}>Prompt {evalVersion(run.configuration.promptVersion)}</small>
      </td>
      <td>{evalRate(run.metrics?.recall)}</td><td>{evalRate(run.metrics?.precision)}</td><td>{evalRate(run.metrics?.grounding)}</td>
      <td>{run.metrics?.dropped ?? "—"}</td><td title={run.datasetVersion}>{evalVersion(run.datasetVersion)}
        {!dashboard && <><br /><small>Scorer {run.scorerVersion}</small></>}</td>
      <td>{evalCost(run)}</td>
      {!dashboard && <td>{run.status === "completed" ? run.inputCount : "—"}</td>}
    </tr>)}</tbody>
  </table></div>;
}

function promptDiff(before: string, after: string) {
  if (before === after) return "No system prompt changes.";
  const left = before.split("\n");
  const right = after.split("\n");
  let first = 0;
  while (first < left.length && first < right.length && left[first] === right[first]) first++;
  let tail = 0;
  while (left.length - tail > first && right.length - tail > first
    && left[left.length - tail - 1] === right[right.length - tail - 1]) tail++;
  return [
    ...left.slice(first, left.length - tail).map((line) => "− " + line),
    ...right.slice(first, right.length - tail).map((line) => "+ " + line),
  ].join("\n");
}

export function CompareEvalRuns({ before, after, onClose, onReplay }: {
  before: string; after: string; onClose: () => void; onReplay?: (run: EvalDatasetRunSummary) => void;
}) {
  const baseline = useEvalRun(before);
  const candidate = useEvalRun(after);
  const a = baseline.data;
  const b = candidate.data;
  const changedVersions = a && b && [
    a.datasetVersion !== b.datasetVersion && "dataset",
    a.scorerVersion !== b.scorerVersion && "scorer",
  ].filter(Boolean);
  const issue = baseline.error?.message ?? candidate.error?.message;
  const metrics = [
    { name: "Recall", a: a?.metrics?.recall, b: b?.metrics?.recall },
    { name: "Precision", a: a?.metrics?.precision, b: b?.metrics?.precision },
    { name: "Grounding", a: a?.metrics?.grounding, b: b?.metrics?.grounding },
  ];
  return <EvalDialog title="Compare runs" onClose={onClose}>
    {(baseline.isPending || candidate.isPending) && <p role="status">Loading runs…</p>}
    {issue && <EvalError message={issue}>
      <Button type="button" onClick={() => { void baseline.refetch(); void candidate.refetch(); }}>Retry</Button>
    </EvalError>}
    {a && b && <>
      {changedVersions && changedVersions.length > 0 && <p role="status">
        Different {changedVersions.join(" and ")} versions. These results describe separate run conditions.
      </p>}
      <div className={styles.grid}>
        <div><h3>Baseline</h3><Configuration run={a} /></div>
        <div><h3>Candidate</h3><Configuration run={b} /></div>
      </div>
      <dl className={styles.metrics}>
        {metrics.map((metric) => <div key={metric.name}><dt>{metric.name}</dt>
          <dd>{evalRate(metric.a)} → {evalRate(metric.b)}</dd>
          {metric.a != null && metric.b != null && <small>{Math.round((metric.b - metric.a) * 100)} percentage points</small>}</div>)}
        <div><dt>Invalid citations</dt><dd>{a.metrics?.dropped ?? "—"} → {b.metrics?.dropped ?? "—"}</dd>
          {a.metrics && b.metrics && <small>Change {b.metrics.dropped - a.metrics.dropped}</small>}</div>
        <div><dt>Cost</dt><dd>{evalCost(a)} → {evalCost(b)}</dd>
          {a.cost.complete && b.cost.complete && a.cost.knownUsd !== null && b.cost.knownUsd !== null
            && <small>Change {usd(b.cost.knownUsd - a.cost.knownUsd)}</small>}</div>
      </dl>
      <section>
        <h3>System prompt diff</h3>
        <pre className={styles.code}>{promptDiff(a.systemPrompt, b.systemPrompt)}</pre>
      </section>
      {onReplay && <div className={styles.actions}><Button type="button" kind="primary" onClick={() => onReplay(a)}>Replay baseline</Button></div>}
    </>}
  </EvalDialog>;
}

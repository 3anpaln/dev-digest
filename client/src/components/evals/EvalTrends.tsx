"use client";

import { Fragment } from "react";
import {
  CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import type { EvalDatasetRunSummary } from "@devdigest/shared";
import { evalCost, evalRate, evalTime, evalVersion } from "./eval-format";
import styles from "./evals.module.css";

const series = [
  { key: "recall", label: "Recall", color: "var(--accent)", dash: undefined },
  { key: "precision", label: "Precision", color: "var(--ok)", dash: "6 3" },
  { key: "grounding", label: "Grounding pass rate", color: "var(--warn)", dash: "2 3" },
] as const;

function trendData(runs: EvalDatasetRunSummary[]) {
  const completed = runs.filter(({ status }) => status === "completed").sort((a, b) =>
    Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
  const points: { id: string; recall: number | null; precision: number | null; grounding: number | null }[] = [];
  const boundaries: { id: string; before: EvalDatasetRunSummary; after: EvalDatasetRunSummary; changed: string }[] = [];
  for (const [index, run] of completed.entries()) {
    const before = completed[index - 1];
    if (before && (before.datasetVersion !== run.datasetVersion || before.scorerVersion !== run.scorerVersion)) {
      const id = `break-${run.id}`;
      const changed = [before.datasetVersion !== run.datasetVersion ? "dataset" : "",
        before.scorerVersion !== run.scorerVersion ? "scorer" : ""].filter(Boolean).join(" and ");
      boundaries.push({ id, before, after: run, changed });
      points.push({ id, recall: null, precision: null, grounding: null });
    }
    points.push({ id: run.id, recall: run.metrics?.recall ?? null,
      precision: run.metrics?.precision ?? null, grounding: run.metrics?.grounding ?? null });
  }
  return { completed, points, boundaries };
}

export function EvalTrends({ runs }: { runs: EvalDatasetRunSummary[] }) {
  const { completed, points, boundaries } = trendData(runs);
  if (!completed.length) return null;
  const byId = new Map(completed.map((run) => [run.id, run]));
  return <section aria-label="Evaluation trends" className={`${styles.stack} ${styles.card}`}>
    <h3>Trends</h3>
    <p className={styles.muted}>Showing {completed.length} completed {completed.length === 1 ? "run" : "runs"} from the loaded history.</p>
    <ResponsiveContainer width="100%" height={240} minWidth={0}>
      <LineChart data={points} accessibilityLayer aria-label="Eval trend chart. Use arrow keys to inspect runs."
        margin={{ top: 12, right: 16, bottom: 4, left: 0 }}>
        <CartesianGrid stroke="var(--border)" vertical={false} />
        <XAxis dataKey="id" tick={{ fontSize: 12, fill: "var(--text-muted)" }} minTickGap={18}
          tickFormatter={(id: string) => {
            const run = byId.get(id);
            return run ? new Date(run.createdAt).toLocaleDateString() : "";
          }} />
        <YAxis domain={[0, 1]} ticks={[0, .25, .5, .75, 1]} tickFormatter={evalRate} width={50}
          tick={{ fontSize: 12, fill: "var(--text-muted)" }} />
        <Tooltip filterNull={false} content={({ active, label }) => {
          const run = active ? byId.get(String(label)) : undefined;
          return run && <div className={styles.card} role="status">
            <strong>{evalTime(run.createdAt)}</strong>
            <dl className={styles.source}>
              {run.owner.kind === "skill" && <><dt>Reviewer</dt><dd>{run.configuration.agentName}</dd></>}
              <dt>Effective model</dt><dd>{run.configuration.model.provider}/{run.configuration.model.model}</dd>
              <dt>Prompt version</dt><dd title={run.configuration.promptVersion}>{evalVersion(run.configuration.promptVersion)}</dd>
              <dt>Dataset version</dt><dd title={run.datasetVersion}>{evalVersion(run.datasetVersion)}</dd>
              <dt>Scorer version</dt><dd>{run.scorerVersion}</dd>
              <dt>Cost</dt><dd>{evalCost(run)}</dd>
              <dt>Trials (scored inputs)</dt><dd>{run.inputCount}</dd>
              {series.map(({ key, label: metric }) => <Fragment key={key}>
                <dt>{metric}</dt><dd>{evalRate(run.metrics?.[key])}</dd>
              </Fragment>)}
            </dl>
          </div>;
        }} />
        <Legend />
        {boundaries.map(({ id }) => <ReferenceLine key={id} x={id} stroke="var(--warn)" strokeDasharray="4 4" />)}
        {series.map(({ key, label, color, dash }) => <Line key={key} dataKey={key} name={label}
          stroke={color} strokeWidth={2} strokeDasharray={dash} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />)}
      </LineChart>
    </ResponsiveContainer>
    {boundaries.length > 0 && <ul className={styles.trendWarnings} aria-label="Comparison warnings">
      {boundaries.map(({ id, before, after, changed }) => <li key={id}>
        Different {changed} versions between {evalTime(before.createdAt)} and {evalTime(after.createdAt)}.
      </li>)}
    </ul>}
  </section>;
}

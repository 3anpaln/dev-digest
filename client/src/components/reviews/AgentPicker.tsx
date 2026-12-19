"use client";

import { useRef, useState } from "react";
import { Button, Icon } from "@devdigest/ui";
import type { ReviewRunResponse } from "@devdigest/shared";
import { useReviewEstimates } from "@/lib/hooks/grouped-review";
import { useRunReview } from "@/lib/hooks/reviews";
import { agentAccent } from "./agent-accent";
import palette from "./agent-accent.module.css";
import styles from "./AgentPicker.module.css";

const defaults = new Set(["General Reviewer", "Performance Reviewer", "Security Reviewer"]);
const currency = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", maximumFractionDigits: 6,
});
export const formatReviewCost = (value: number) => currency.format(value);
const duration = (value: number) => `${Number((value / 1000).toFixed(1))} s`;

export function AgentPicker({ prId, compact = false, onStarted, onStart, onSettled }: {
  prId: string;
  compact?: boolean;
  onStarted: (response: ReviewRunResponse) => void;
  onStart?: () => void;
  onSettled?: () => void;
}) {
  const estimates = useReviewEstimates(prId);
  const run = useRunReview();
  const submitting = useRef(false);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const agents = estimates.data ?? [];
  const selected = agents.filter((agent) => overrides[agent.id] ?? defaults.has(agent.name));
  const knownCosts = selected.flatMap(({ cost_usd }) => cost_usd === null ? [] : [cost_usd]);
  const cost = knownCosts.reduce((total, value) => total + value, 0);
  const allSelected = selected.length === agents.length;

  async function launch() {
    if (submitting.current || !selected.length) return;
    submitting.current = true;
    onStart?.();
    try {
      onStarted(await run.mutateAsync({ prId, agentIds: selected.map(({ id }) => id) }));
    } catch {
      // The mutation's error is shown beside the retained selection.
    } finally {
      submitting.current = false;
      onSettled?.();
    }
  }

  if (estimates.isPending) return <p role="status">Loading eligible agents…</p>;
  if (estimates.isError && !estimates.data) return <div role="alert">
    Could not load eligible agents. <button type="button" onClick={() => void estimates.refetch()}>Retry</button>
  </div>;
  if (!agents.length) return <p>No eligible agents for this pull request.</p>;

  return <div className={styles.picker} data-compact={compact}>
    <fieldset disabled={run.isPending} className={styles.fieldset}>
      <legend>{compact ? "Pick agents to run" : "Agents to run"}</legend>
      <label className={styles.selectAll}><input type="checkbox" checked={allSelected}
        ref={(input) => { if (input) input.indeterminate = selected.length > 0 && !allSelected; }}
        onChange={(event) => {
          const checked = event.currentTarget.checked;
          setOverrides(Object.fromEntries(agents.map(({ id }) => [id, checked])));
        }} /> Select all</label>
      {agents.map((agent) => <label key={agent.id} className={`${styles.agent} ${palette.accent}`}
        data-agent-accent={agentAccent(agent.id)}
        data-selected={overrides[agent.id] ?? defaults.has(agent.name)}>
        <input type="checkbox" checked={overrides[agent.id] ?? defaults.has(agent.name)}
          onChange={(event) => {
            const checked = event.currentTarget.checked;
            setOverrides((previous) => ({ ...previous, [agent.id]: checked }));
          }} />
        <span className={styles.agentIcon}><Icon.Cpu size={16} aria-hidden /></span>
        <span className={styles.agentName}>{agent.name}</span>
        <small className={styles.estimate}>
          {agent.duration_ms === null ? "Time estimate unavailable" : duration(agent.duration_ms)}
          {" · "}
          {agent.cost_usd === null ? "Cost estimate unavailable" : formatReviewCost(agent.cost_usd)}
        </small>
      </label>)}
    </fieldset>
    <div className={styles.footer}>
      <Button type="button" kind="primary" icon="Users" full={compact}
        disabled={!selected.length || run.isPending} loading={run.isPending} onClick={() => void launch()}>
        Run multi-agent review ({selected.length})
      </Button>
      {selected.length > 0 && <div aria-live="polite" className={styles.summary}>
        <div>{selected.some(({ duration_ms }) => duration_ms === null)
          ? "Time estimate unavailable"
          : `Parallel duration: ${duration(Math.max(...selected.map(({ duration_ms }) => duration_ms!)))}`}</div>
        <div>{knownCosts.length === 0 ? "Cost estimate unavailable"
          : knownCosts.length === selected.length ? `Total cost: ${formatReviewCost(cost)}`
          : `Known cost: ${formatReviewCost(cost)} (${knownCosts.length} of ${selected.length} agents)`}</div>
      </div>}
    </div>
    {run.isError && <p role="alert">{run.error.message}</p>}
  </div>;
}

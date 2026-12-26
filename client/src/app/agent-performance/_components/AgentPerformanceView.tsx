"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import type { AgentPerf, AgentPerformanceRange, AgentPerfRow } from "@devdigest/shared";
import { Button, Donut, Icon } from "@devdigest/ui";
import { useAgentPerformance } from "@/lib/hooks/agent-performance";
import { useWorkspace } from "@/lib/hooks/workspace";
import { PeriodControl } from "./PeriodControl";
import styles from "./agent-performance.module.css";

const unavailable = "—";
const rankedDecisions = 10;
const colors = ["var(--accent)", "var(--warn)", "var(--ok)", "var(--crit)", "#8b5cf6", "#0e9cae"];
type Sort = "ascending" | "descending";

function usePerformanceFormat() {
  const t = useTranslations("agentPerformance");
  const format = useFormatter();
  return {
    money: (value: number | null) => value === null ? unavailable : format.number(value, { style: "currency", currency: "USD" }),
    rate: (value: number | null) => value === null ? unavailable : format.number(value, { style: "percent" }),
    name: (agent: AgentPerfRow) => agent.agent_name ?? t(agent.agent_id ? "historicalAgent" : "unknownAgent"),
  };
}

function Metric({ label, value, details, compact = false }: {
  label: string;
  value: ReactNode;
  details?: ReactNode;
  compact?: boolean;
}) {
  return <div className={styles.metric}>
    <dt>{label}</dt>
    <dd className={compact ? styles.compactMetric : styles.metricValue}>{value}</dd>
    {details && <dd className={styles.note}>{details}</dd>}
  </div>;
}

function Summary({ data }: { data: AgentPerf }) {
  const t = useTranslations("agentPerformance");
  const format = useFormatter();
  const display = usePerformanceFormat();
  const summary = data.summary;
  const mostActive = data.agents.find((agent) => agent.key === summary.most_active_agent);
  return <dl className={styles.metrics}>
    <Metric label={t("summary.totalRuns")} value={format.number(summary.runs)} />
    <Metric label={t("summary.totalCost")} value={display.money(summary.total_cost_usd)}
      details={summary.priced_runs < summary.runs && t("summary.coverage", { priced: summary.priced_runs, total: summary.runs })} />
    <Metric label={t("summary.avgAcceptRate")} value={display.rate(summary.avg_accept_rate)}
      details={t("decisions", { count: summary.decisions })} />
    <Metric label={t("summary.mostActive")} compact value={mostActive ? display.name(mostActive) : unavailable}
      details={mostActive && <>
        <span>{t("summary.runs", { count: mostActive.runs })}</span>
        {" · "}<AcceptRate row={mostActive} />
      </>} />
  </dl>;
}

function AcceptRate({ row }: { row: AgentPerfRow }) {
  const t = useTranslations("agentPerformance");
  const { rate } = usePerformanceFormat();
  return <span className={styles.acceptRate}>
    <strong>{rate(row.accept_rate)}</strong>
    <span className={styles.note}>{t("decisions", { count: row.decisions })}</span>
    {row.decisions > 0 && row.decisions < rankedDecisions && <span className={styles.sample}>{t("smallSample")}</span>}
  </span>;
}

function sortAgents(agents: AgentPerfRow[], direction: Sort | null) {
  if (!direction) return agents;
  const ranked = agents.filter((row) => row.decisions >= rankedDecisions && row.accept_rate !== null);
  ranked.sort((a, b) => {
    const difference = (a.accept_rate ?? 0) - (b.accept_rate ?? 0);
    return direction === "ascending" ? difference : -difference;
  });
  return [...ranked, ...agents.filter((row) => row.decisions < rankedDecisions || row.accept_rate === null)];
}

function AgentTable({ agents, sort, onSort }: {
  agents: AgentPerfRow[];
  sort: Sort | null;
  onSort: () => void;
}) {
  const t = useTranslations("agentPerformance.table");
  const format = useFormatter();
  const display = usePerformanceFormat();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return <div className={styles.tablePanel}>
    <table aria-label={t("agent")} className={styles.table}>
      <thead><tr>
        <th scope="col">{t("agent")}</th>
        <th scope="col">{t("runs")}</th>
        <th scope="col">{t("cost")}</th>
        <th scope="col">{t("duration")}</th>
        <th scope="col" aria-sort={sort ?? "none"}>
          <button className={styles.sortButton} type="button" onClick={onSort}>
            {t("accept")} {sort === "ascending" ? <Icon.ArrowUp size={14} aria-hidden /> : <Icon.ArrowDown size={14} aria-hidden />}
          </button>
        </th>
        <th scope="col">{t("lastRun")}</th>
        <th scope="col">{t("view")}</th>
      </tr></thead>
      <tbody>{sortAgents(agents, sort).map((row) => {
        const name = display.name(row);
        return <tr key={row.key}>
          <th scope="row"><span className={styles.agentName}><Icon.Cpu size={16} aria-hidden />{name}</span></th>
          <td>{format.number(row.runs)}</td>
          <td>{display.money(row.avg_cost_usd)}</td>
          <td>{row.avg_latency_ms === null ? unavailable : format.number(row.avg_latency_ms / 1_000, {
            style: "unit", unit: "second", unitDisplay: "narrow", maximumFractionDigits: 2,
          })}</td>
          <td><AcceptRate row={row} /></td>
          <td>{row.last_run_at ? <time dateTime={row.last_run_at}>
            {format.dateTime(new Date(row.last_run_at), { dateStyle: "medium", timeStyle: "short", timeZone })}
          </time> : unavailable}</td>
          <td>{row.detail_agent_id && <Link href={`/agents/${row.detail_agent_id}`} aria-label={t("viewAgent", { agent: name })}>
            {t("view")}
          </Link>}</td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

function CostPanel({ title, buckets, unknown }: {
  title: string;
  buckets: AgentPerf["cost_by_agent"];
  unknown: string;
}) {
  const { money } = usePerformanceFormat();
  return <section className={styles.costPanel}>
    <h3>{title}</h3>
    {buckets.some((bucket) => bucket.value > 0) ? <div className={styles.donut}>
      <Donut segments={buckets.map((bucket, index) => ({
        label: bucket.label ?? unknown,
        value: bucket.value,
        color: colors[index % colors.length] ?? "var(--accent)",
      }))} />
    </div> : <dl className={styles.costList}>{buckets.map((bucket) => <div key={bucket.key}>
      <dt>{bucket.label ?? unknown}</dt><dd>{money(bucket.value)}</dd>
    </div>)}</dl>}
  </section>;
}

function CostBreakdown({ data }: { data: AgentPerf }) {
  const t = useTranslations("agentPerformance");
  return <section aria-labelledby="agent-cost-title">
    <h2 id="agent-cost-title" className={styles.sectionTitle}>{t("costBreakdown")}</h2>
    {data.summary.priced_runs === 0 ? <p className={styles.state}>{t("noCost")}</p> : <div className={styles.costGrid}>
      <CostPanel title={t("costByAgent")} buckets={data.cost_by_agent} unknown={t("unknownAgent")} />
      <CostPanel title={t("costByModel")} buckets={data.cost_by_model} unknown={t("unknownModel")} />
    </div>}
  </section>;
}

export function AgentPerformanceView() {
  const t = useTranslations("agentPerformance");
  const [range, setRange] = useState<AgentPerformanceRange>({ mode: "30d" });
  const [sort, setSort] = useState<Sort | null>(null);
  const workspace = useWorkspace();
  const query = useAgentPerformance(workspace.data?.workspaceId, range);
  const state = workspace.isError ? workspace : query;

  return <section className={styles.page} aria-labelledby="agent-performance-title">
    <header className={styles.header}>
      <h1 id="agent-performance-title">{t("title")}</h1>
      <PeriodControl range={range} onChange={setRange} />
    </header>
    {workspace.isError || query.isError ? <div className={styles.state} role="alert">
      {t("loadError")} <Button size="sm" onClick={() => void state.refetch()} disabled={state.isFetching}>{t("retry")}</Button>
    </div> : query.isPending ? <p className={styles.state} role="status">{t("loading")}</p> : <>
      <Summary data={query.data} />
      {query.data.summary.runs === 0 ? <p className={styles.state}>{t("empty")}</p> : <>
        <AgentTable agents={query.data.agents} sort={sort}
          onSort={() => setSort(sort === "descending" ? "ascending" : "descending")} />
        <CostBreakdown data={query.data} />
      </>}
    </>}
  </section>;
}

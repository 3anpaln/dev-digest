"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Badge, Button, Icon } from "@devdigest/ui";
import type { FindingRecord, GroupedReviewChild } from "@devdigest/shared";
import { AppShell } from "@/components/app-shell";
import { formatReviewCost } from "@/components/reviews/AgentPicker";
import { agentAccent } from "@/components/reviews/agent-accent";
import palette from "@/components/reviews/agent-accent.module.css";
import { useGroupedReview } from "@/lib/hooks/grouped-review";
import { useFindingAction } from "@/lib/hooks/reviews";
import { FindingCard } from "@/app/repos/[repoId]/pulls/[number]/_components/FindingCard/FindingCard";
import RunTraceDrawer from "@/app/repos/[repoId]/pulls/[number]/_components/RunTraceDrawer";
import { REVIEW_CURRENT_REVISION_ID } from "@/app/repos/[repoId]/pulls/[number]/_components/RunReviewDropdown/constants";
import styles from "../review.module.css";

const statusStyle = {
  running: { color: "var(--accent-text)", bg: "var(--accent-bg)" },
  done: { color: "var(--ok)", bg: "var(--ok-bg)" },
  failed: { color: "var(--crit)", bg: "var(--crit-bg)" },
  cancelled: { color: "var(--text-secondary)", bg: "var(--bg-hover)" },
};

function OriginalFinding({ finding, prId, reviewHref, refresh }: {
  finding: FindingRecord;
  prId: string;
  reviewHref: string;
  refresh: () => Promise<unknown>;
}) {
  const mutation = useFindingAction();
  return <>
    <FindingCard f={finding} pending={mutation.isPending} evalEligible reviewHref={reviewHref}
      learnUnavailableReason="Learn will be available when Developer Zone Memory is ready."
      onAction={(action) => mutation.mutate({ findingId: finding.id, action, prId }, {
        onSuccess: async () => { await refresh(); },
      })} />
    {mutation.isError && <p role="alert">{mutation.error.message}</p>}
  </>;
}

export default function GroupedResultsPage() {
  const { id } = useParams<{ id: string }>();
  const query = useGroupedReview(id);
  const [mode, setMode] = useState<"columns" | "tabs">("columns");
  const [selected, setSelected] = useState("");
  const [traceId, setTraceId] = useState("");
  const [conflictsOnly, setConflictsOnly] = useState(false);
  const group = query.data;
  const prHref = group ? `/repos/${group.repo_id}/pulls/${group.pr_number}` : "";
  const reviewHref = `${prHref}#${REVIEW_CURRENT_REVISION_ID}`;
  const active = group?.children.find(({ run_id }) => run_id === selected) ?? group?.children[0];
  const trace = group?.children.find(({ run_id }) => run_id === traceId);

  function track(child: GroupedReviewChild) {
    return <section className={`${styles.track} ${palette.accent}`} key={child.run_id}
      data-agent-accent={agentAccent(child.agent_id)} data-status={child.status}>
      <header className={styles.trackHeader}>
        <span className={styles.agentIcon}><Icon.Cpu size={16} aria-hidden /></span>
        <div>
          <h3>{child.agent_name}</h3>
          <div className={styles.trackMeta}>
            <Badge dot {...statusStyle[child.status]}>{child.status}</Badge>
            {child.cost_usd !== null && <span className="mono">{formatReviewCost(child.cost_usd)}</span>}
          </div>
        </div>
      </header>
      <div className={styles.trackBody}>
        {child.error && <p className={styles.runError}>{child.error}</p>}
        {child.status === "done" && !child.findings.length && <p className={styles.muted}>No findings.</p>}
        {child.findings.map((finding) => <OriginalFinding key={finding.id} finding={finding}
          prId={group!.pr_id} reviewHref={reviewHref} refresh={query.refetch} />)}
      </div>
      <footer className={styles.trackFooter}>
        <Button kind="tertiary" size="sm" icon="Activity" onClick={() => setTraceId(child.run_id)}>View trace</Button>
        <span className={styles.muted}>{child.findings.length} {child.findings.length === 1 ? "finding" : "findings"}</span>
      </footer>
    </section>;
  }

  return <AppShell crumb={[{ label: "Multi-Agent Review", href: "/multi-agent" },
    { label: group ? `#${group.pr_number}` : "Results" }]}>
    <section className={styles.page}>
      <header className={styles.resultsHeader}>
        <div className={styles.intro}>
          <h1>Multi-Agent Review</h1>
          {group && <p><Link className={styles.textLink} href={prHref}>PR #{group.pr_number}</Link>
            <span> · {group.children.length} {group.children.length === 1 ? "agent" : "agents"}</span></p>}
        </div>
        <div className={styles.headerActions}>
          <Link href="/multi-agent/history" className={styles.actionLink}><Icon.History size={14} aria-hidden />Run history</Link>
          <Link href="/multi-agent" className={styles.actionLink}><Icon.Settings size={14} aria-hidden />Configure run</Link>
        </div>
      </header>
      {query.isPending && <p role="status">Loading review results…</p>}
      {query.isError && <p role="alert">Could not load review results. <Button size="sm" onClick={() => void query.refetch()}>Retry</Button></p>}
      {group && <>
        <div className={styles.controls}>
          <h2>Review Agents</h2>
          <div role="group" aria-label="Results layout" className={styles.segment}>
            <Button type="button" kind="tertiary" size="sm" active={mode === "columns"} aria-pressed={mode === "columns"} onClick={() => setMode("columns")}>Columns</Button>
            <Button type="button" kind="tertiary" size="sm" active={mode === "tabs"} aria-pressed={mode === "tabs"} onClick={() => setMode("tabs")}>Tabs</Button>
          </div>
        </div>
        {!group.children.length && <p>No agent runs are available.</p>}
        {mode === "columns" ? <div className={styles.tracks}>{group.children.map(track)}</div> : active && <>
          <div role="tablist" aria-label="Review agents" className={styles.tabs}>
            {group.children.map((child, index) => <button type="button" role="tab" key={child.run_id}
              className={palette.accent} data-agent-accent={agentAccent(child.agent_id)}
              id={`agent-tab-${child.run_id}`} aria-controls="agent-results"
              aria-selected={child.run_id === active.run_id} tabIndex={child.run_id === active.run_id ? 0 : -1}
              onClick={() => setSelected(child.run_id)}
              onKeyDown={(event) => {
                const count = group.children.length;
                const nextIndex = event.key === "ArrowRight" ? (index + 1) % count
                  : event.key === "ArrowLeft" ? (index + count - 1) % count
                  : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : undefined;
                if (nextIndex === undefined) return;
                event.preventDefault();
                const next = group.children[nextIndex]!;
                setSelected(next.run_id);
                document.getElementById(`agent-tab-${next.run_id}`)?.focus();
              }}>{child.agent_name}</button>)}
          </div>
          <div role="tabpanel" id="agent-results" aria-labelledby={`agent-tab-${active.run_id}`}>{track(active)}</div>
        </>}
        <div className={styles.controls}>
          <h2><Icon.Activity size={15} aria-hidden />Where agents disagree</h2>
          <label className={styles.filter}><input type="checkbox" checked={conflictsOnly}
            onChange={(event) => setConflictsOnly(event.target.checked)} /> Show only conflicts</label>
        </div>
        {!group.groups.some((item) => !conflictsOnly || item.conflict) && <p className={styles.muted}>No {conflictsOnly ? "conflicts" : "finding groups"} yet.</p>}
        <div className={styles.groups}>
          {group.groups.filter((item) => !conflictsOnly || item.conflict).map(({ members }) => {
            const original = members[0]!.finding;
            return <section className={styles.group} key={original.id}>
              <h3 className={styles.groupHeader}><code>{original.file}:{original.start_line}</code>{original.title}</h3>
              <ul className={styles.verdicts}>
                {group.children.map((child) => {
                  const matching = members.filter(({ run_id }) => run_id === child.run_id);
                  return <li key={child.run_id}>
                    <strong>{child.agent_name}</strong>
                    <span className={styles.muted}>{matching.length
                      ? [...new Set(matching.map(({ finding }) => finding.severity))].join(", ")
                      : child.status === "done" ? "did not flag" : child.status}</span>
                    {matching.map(({ finding }) => <OriginalFinding key={finding.id} finding={finding}
                      prId={group.pr_id} reviewHref={reviewHref} refresh={query.refetch} />)}
                  </li>;
                })}
              </ul>
            </section>;
          })}
        </div>
      </>}
      {trace && <RunTraceDrawer key={trace.run_id} runId={trace.run_id} agentName={trace.agent_name}
        prNumber={group?.pr_number} findings={trace.findings} running={trace.status === "running"} status={trace.status}
        onClose={() => setTraceId("")} />}
    </section>
  </AppShell>;
}

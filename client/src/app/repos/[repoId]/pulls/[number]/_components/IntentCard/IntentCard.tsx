"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button, Icon } from "@devdigest/ui";
import type { IntentSource } from "@devdigest/shared";
import { usePrIntent, useRefreshPrIntent } from "../../../../../../../lib/hooks/reviews";
import s from "./intent-card.module.css";

const sourceLabels: Record<IntentSource["kind"], string> = {
  title: "PR title",
  description: "PR description",
  changes: "Files and hunk headers",
  ticket: "Ticket",
  document: "Plan or specification",
};

function IntentSummary({ text }: { text: string }) {
  const id = useId();
  const summaryRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useEffect(() => {
    const summary = summaryRef.current;
    if (!summary) return;

    const measure = () => setOverflows(summary.scrollHeight > summary.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(summary);
    return () => observer.disconnect();
  }, [expanded, text]);

  const scrollable = expanded && overflows;

  return (
    <div className={s.summary}>
      <div
        id={id}
        ref={summaryRef}
        className={expanded ? s.summaryExpanded : s.summaryPreview}
        tabIndex={scrollable ? 0 : undefined}
        role={scrollable ? "region" : undefined}
        aria-label={scrollable ? "Intent summary" : undefined}
      >
        {text}
      </div>
      {(overflows || expanded) && (
        <button
          type="button"
          className={s.summaryToggle}
          aria-controls={id}
          aria-expanded={expanded}
          onClick={() => {
            if (expanded && summaryRef.current) summaryRef.current.scrollTop = 0;
            setExpanded(!expanded);
          }}
        >
          {expanded ? "Show less" : "Show more"}
          <Icon.ChevronDown size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function ScopeList({ scope, items }: { scope: "in" | "out"; items: string[] }) {
  const Marker = scope === "in" ? Icon.Check : Icon.X;
  return (
    <div className={s.scopePanel} data-scope={scope}>
      <h3 className={s.scopeTitle}>
        <Marker size={16} aria-hidden="true" />
        {scope === "in" ? "In scope" : "Out of scope"}
      </h3>
      {items.length ? (
        <ul className={s.scopeList}>
          {[...new Set(items)].map((item) => <li key={item}>{item}</li>)}
        </ul>
      ) : <p className={s.muted}>No items specified</p>}
    </div>
  );
}

export function IntentCard({ prId, reviewRunning, revision }: {
  prId: string;
  reviewRunning: boolean;
  revision: string;
}) {
  const titleId = useId();
  const { data: intent, isLoading, isError, refetch } = usePrIntent(prId, reviewRunning);
  const refresh = useRefreshPrIntent(prId);

  useEffect(() => {
    void refetch({ cancelRefetch: false });
  }, [refetch, reviewRunning, revision]);

  return (
    <section className={s.card} aria-labelledby={titleId} aria-busy={refresh.isPending || isLoading}>
      <header className={s.header}>
        <div className={s.heading}>
          <span className={s.headingIcon}><Icon.Target size={18} aria-hidden="true" /></span>
          <h2 id={titleId}>Intent</h2>
          {intent && <span className={s.confidence} data-confidence={intent.confidence}>{intent.confidence} confidence</span>}
        </div>
        <Button className={s.action} type="button" kind="secondary" icon="RefreshCw" loading={refresh.isPending} onClick={() => refresh.mutate()}>
          {refresh.isPending ? "Evaluating…" : intent ? "Re-evaluate intent" : "Evaluate intent"}
        </Button>
      </header>

      {refresh.isError && <p className={s.alert} role="alert">{refresh.error.message}</p>}
      {isError && <p className={s.alert} role="alert">Could not load saved intent. <button type="button" className={s.retry} onClick={() => void refetch()}>Retry</button></p>}
      {intent ? (
        <>
          {intent.stale && <p className={s.alert} role="status">This intent is from an earlier version of the pull request.</p>}
          <IntentSummary key={intent.summary} text={intent.summary} />
          <div className={s.scope}>
            <ScopeList scope="in" items={intent.in_scope} />
            <ScopeList scope="out" items={intent.out_of_scope} />
          </div>
          <details className={s.sources} open={intent.sources.some(({ status }) => status === "unavailable") || undefined}>
            <summary>Evidence sources</summary>
            <ul>
              {intent.sources.map(({ kind, status, reference }) => (
                <li key={kind + (reference ?? "")}>
                  <span>
                    <span className={s.sourceName}>{sourceLabels[kind]}</span>
                    {reference && <span className={s.sourceReference}>{reference}</span>}
                  </span>
                  <span className={s.sourceStatus} data-status={status}>
                    {status === "used" ? "Used" : status === "partial" ? "Partial" : "Unavailable"}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </>
      ) : !isError && (
        <p className={s.muted} role="status">
          {isLoading ? "Loading intent…" : reviewRunning ? "Intent will appear when classification completes." : "Evaluate the pull request to see its motivation and scope."}
        </p>
      )}
    </section>
  );
}

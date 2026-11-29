"use client";

import { useEffect, useId } from "react";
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

function ScopeList({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h3 className={s.scopeTitle}>{title}</h3>
      {items.length ? (
        <ul className={s.scopeList}>
          {[...new Set(items)].map((item) => <li key={item}>{item}</li>)}
        </ul>
      ) : <p className={s.muted}>Unspecified</p>}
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
          <Icon.Target size={15} aria-hidden="true" />
          <h2 id={titleId}>Intent</h2>
          {intent && <span className={s.confidence} data-confidence={intent.confidence}>{intent.confidence} confidence</span>}
        </div>
        <Button type="button" size="sm" kind="ghost" icon="RefreshCw" loading={refresh.isPending} onClick={() => refresh.mutate()}>
          {refresh.isPending ? "Evaluating…" : intent ? "Re-evaluate intent" : "Evaluate intent"}
        </Button>
      </header>

      {refresh.isError && <p className={s.alert} role="alert">{refresh.error.message}</p>}
      {isError && <p className={s.alert} role="alert">Could not load saved intent. <button type="button" className={s.retry} onClick={() => void refetch()}>Retry</button></p>}
      {intent ? (
        <>
          {intent.stale && <p className={s.alert} role="status">This intent is from an earlier version of the pull request.</p>}
          <p className={s.summary}>{intent.summary}</p>
          <div className={s.scope}>
            <ScopeList title="In scope" items={intent.in_scope} />
            <ScopeList title="Out of scope" items={intent.out_of_scope} />
          </div>
          <details className={s.sources} open={intent.sources.some(({ status }) => status === "unavailable") || undefined}>
            <summary>Evidence sources</summary>
            <ul>
              {intent.sources.map(({ kind, status, reference }) => (
                <li key={kind + (reference ?? "")}>
                  <span>{sourceLabels[kind]}{reference && <span className={s.muted}> · {reference}</span>}</span>
                  <span className={status === "unavailable" ? s.alert : s.muted}>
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

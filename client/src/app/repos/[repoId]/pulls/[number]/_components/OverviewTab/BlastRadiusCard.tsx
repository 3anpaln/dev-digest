import { useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { BlastRadiusResponse } from "@devdigest/shared";
import { Button, Icon } from "@devdigest/ui";
import { githubBlobUrl } from "../../../../../../../lib/github-urls";
import { useBlastRadius } from "../../../../../../../lib/hooks/blast-radius";
import { useRepoResync } from "@/lib/hooks/repo-resync";
import { ImpactFacts } from "./BlastImpactFacts";
import { BlastRadiusGraph } from "./BlastRadiusGraph";
import styles from "./overview.module.css";

const metrics = {
  symbols: Icon.Code,
  callers: Icon.CornerDownRight,
  endpoints: Icon.Globe,
  crons: Icon.Clock,
} satisfies Record<keyof BlastRadiusResponse["counts"], typeof Icon.Code>;

function BlastSummary({ counts }: { counts: BlastRadiusResponse["counts"] }) {
  const t = useTranslations("blast");

  return (
    <ul className={styles.metrics} aria-label={t("summary")}>
      {(Object.keys(metrics) as Array<keyof typeof metrics>).map((stat) => {
        const MetricIcon = metrics[stat];
        return (
          <li key={stat}>
            <MetricIcon size={15} aria-hidden="true" />
            <span>{t.rich(`stat.${stat}`, { count: counts[stat], strong: (value) => <strong>{value}</strong> })}</span>
          </li>
        );
      })}
    </ul>
  );
}

function SymbolRow({ impact, initiallyOpen, repoFullName, indexedSha }: {
  impact: BlastRadiusResponse["downstream"][number];
  initiallyOpen: boolean;
  repoFullName: string | null;
  indexedSha: string | null;
}) {
  const t = useTranslations("blast");
  const id = useId();
  const [expanded, setExpanded] = useState(initiallyOpen);

  return (
    <li className={styles.symbolRow}>
      <button
        type="button"
        className={styles.symbolToggle}
        aria-controls={id}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <Icon.ChevronRight className={styles.chevron} size={16} aria-hidden="true" />
        <Icon.Code className={styles.symbolIcon} size={16} aria-hidden="true" />
        <span className={styles.symbolIdentity}>
          <code>{impact.symbol}</code>
          <span>{impact.symbol_file}</span>
        </span>
        <span className={styles.callerCount}>{t("callerCount", { count: impact.callers.length })}</span>
      </button>
      <div id={id} className={styles.symbolBody} hidden={!expanded}>
        {impact.callers.length > 0 ? (
          <ul className={styles.callers}>
            {impact.callers.map(({ name, file, line }) => {
              const label = `${file}:${line}`;
              return (
                <li key={JSON.stringify([file, line, name])}>
                  <Icon.CornerDownRight size={15} aria-hidden="true" />
                  {repoFullName && indexedSha ? (
                    <a href={githubBlobUrl(repoFullName, indexedSha, file, line)} target="_blank" rel="noopener noreferrer" title={name}>
                      {label}
                    </a>
                  ) : <span>{label}</span>}
                </li>
              );
            })}
          </ul>
        ) : <p className={styles.muted}>{t("noSymbolCallers")}</p>}
        <ImpactFacts kind="endpoints" facts={impact.endpoints_affected} />
        <ImpactFacts kind="crons" facts={impact.crons_affected} />
      </div>
    </li>
  );
}

export function BlastRadiusCard({ prId, revision, repoId, repoFullName }: {
  prId: string;
  revision: string;
  repoId: string;
  repoFullName: string | null;
}) {
  const { data, isLoading, isError, refetch } = useBlastRadius(prId, revision);
  const reason = data?.degraded ? data.reason ?? "no_data" : null;
  const canResync = reason === "index_partial" || reason === "index_failed" || reason === "no_data";
  const { start, busy, phase } = useRepoResync(repoId, canResync, refetch);
  return <BlastRadiusView data={data} repoFullName={repoFullName} live={{ isLoading, isError, refetch, start, busy, phase, canResync }} />;
}

export function BlastRadiusView({ data, repoFullName, title, live }: {
  data?: BlastRadiusResponse;
  repoFullName: string | null;
  title?: string;
  live?: Pick<ReturnType<typeof useBlastRadius>, "isLoading" | "isError" | "refetch"> &
    ReturnType<typeof useRepoResync> & { canResync: boolean };
}) {
  const t = useTranslations("blast");
  const titleId = useId();
  const content = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<"tree" | "graph">("tree");
  const [showWithoutCallers, setShowWithoutCallers] = useState(false);
  const impacts = data?.downstream ?? [];
  const withCallers = impacts.filter(({ callers }) => callers.length > 0);
  const withoutCallersCount = impacts.length - withCallers.length;
  const visibleImpacts = showWithoutCallers ? impacts : withCallers;
  const reason = data?.degraded ? data.reason ?? "no_data" : null;

  return (
    <section className={styles.card} aria-labelledby={titleId}>
      <header className={styles.heading}>
        <span className={styles.headingIcon}><Icon.Workflow size={18} aria-hidden="true" /></span>
        {title ? <h3 id={titleId}>{title}</h3> : <h2 id={titleId}>{t("title")}</h2>}
      </header>

      {data && (
        <div className={styles.toolbar}>
          <BlastSummary counts={data.counts} />
          <div className={styles.viewSwitch} role="group" aria-label={t("view.label")}>
            {(["tree", "graph"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={view === mode}
                onClick={() => {
                  if (mode === view) return;
                  setView(mode);
                  if (content.current) content.current.scrollTop = 0;
                }}
              >
                {t(`view.${mode}`)}
              </button>
            ))}
          </div>
          {withoutCallersCount > 0 && (
            <label className={styles.callerFilter}>
              <input
                type="checkbox"
                checked={showWithoutCallers}
                onChange={(event) => setShowWithoutCallers(event.target.checked)}
              />
              {t("showWithoutCallers", { count: withoutCallersCount })}
            </label>
          )}
        </div>
      )}

      <div ref={content} className={styles.content} role="region" aria-label={t("details")} tabIndex={data ? 0 : undefined}>
        {live?.isLoading && <p className={styles.muted} role="status">{t("loading")}</p>}
        {live?.isError && (
          <div className={styles.notice} role="alert">
            <span>{t("error")}</span>
            <Button size="sm" type="button" onClick={() => void live.refetch()}>{t("retry")}</Button>
          </div>
        )}
        {data && (
          <>
            {(reason || live?.busy) && (
              <div className={styles.notice}>
                {reason && <span role="status"><Icon.AlertTriangle size={16} aria-hidden="true" />{t(`index.${reason}`)}</span>}
                {live && (live.canResync || live.busy) && (
                  <Button size="sm" type="button" icon="RefreshCw" disabled={live.busy} onClick={() => void live.start()}>
                    {t("resync.action")}
                  </Button>
                )}
              </div>
            )}
            {live?.phase && <p className={styles.muted} role={live.phase === "failed" ? "alert" : "status"}>{t(`resync.${live.phase}`)}</p>}
            {!data.pr_files_complete && <p className={styles.notice} role="status">{t("incompleteFiles")}</p>}
            {view === "tree" && ((!reason && data.pr_files_complete) || !live) && data.counts.callers === 0 && (
              <p className={styles.muted} role="status">{t("noDownstream")}</p>
            )}
            {visibleImpacts.length > 0 && (
              <ul className={styles.tree} hidden={view !== "tree"}>
                {visibleImpacts.map((impact, index) => (
                  <SymbolRow
                    key={JSON.stringify([impact.symbol_file, impact.symbol])}
                    impact={impact}
                    initiallyOpen={index === 0}
                    repoFullName={repoFullName}
                    indexedSha={data.indexed_sha}
                  />
                ))}
              </ul>
            )}
            {view === "graph" && <BlastRadiusGraph data={data} impacts={visibleImpacts} repoFullName={repoFullName} />}
          </>
        )}
      </div>
    </section>
  );
}

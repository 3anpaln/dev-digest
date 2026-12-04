import { useState } from "react";
import { useTranslations } from "next-intl";
import { Icon } from "@devdigest/ui";
import type { BlastRadiusResponse } from "@devdigest/shared";
import { githubBlobUrl } from "@/lib/github-urls";
import { ImpactFacts } from "./BlastImpactFacts";
import styles from "./overview.module.css";

type Impact = BlastRadiusResponse["downstream"][number];
const symbolKey = ({ symbol_file, symbol }: Impact) => JSON.stringify([symbol_file, symbol]);

export function BlastRadiusGraph({ data, impacts, repoFullName }: {
  data: BlastRadiusResponse;
  impacts: Impact[];
  repoFullName: string | null;
}) {
  const t = useTranslations("blast");
  const [selection, setSelection] = useState<string>();
  const impact = impacts.find((row) => symbolKey(row) === selection) ?? impacts[0];
  if (!impact) return <p className={styles.muted}>{t("graph.empty")}</p>;

  const callersByFile = new Map<string, Impact["callers"]>();
  for (const caller of impact.callers) {
    const callers = callersByFile.get(caller.file) ?? [];
    callers.push(caller);
    callersByFile.set(caller.file, callers);
  }
  const factsByFile = new Map(data.caller_file_facts?.map((facts) => [facts.file, facts]));
  const indexedSha = data.indexed_sha;

  return (
    <div className={styles.graph} role="group" aria-label={t("graph.ariaLabel")}>
      {impacts.length > 1 && (
        <label className={styles.graphSelect}>
          {t("graph.symbol")}
          <select value={symbolKey(impact)} onChange={(event) => setSelection(event.target.value)}>
            {impacts.map((row) => (
              <option key={symbolKey(row)} value={symbolKey(row)}>{row.symbol} · {row.symbol_file}</option>
            ))}
          </select>
        </label>
      )}
      <div className={styles.graphLayout} data-compact={impact.callers.length <= 4}>
        <div className={styles.graphRoot}>
          <code title={impact.symbol}>{impact.symbol}</code>
          <small className={styles.graphPath} title={impact.symbol_file}>{impact.symbol_file}</small>
        </div>
        {callersByFile.size ? (
          <ul className={styles.graphBranches} aria-label={t("graph.callerFiles")}>
            {[...callersByFile].map(([file, callers]) => {
              const facts = factsByFile.get(file);
              return (
                <li key={file} className={styles.graphBranch}>
                  <div className={styles.graphCaller}>
                    <ul className={styles.graphCallerLinks}>
                      {callers.map(({ name, line }) => (
                        <li key={JSON.stringify([name, line])}>
                          <Icon.CornerDownRight size={14} aria-hidden="true" />
                          {repoFullName && indexedSha ? (
                            <a href={githubBlobUrl(repoFullName, indexedSha, file, line)} target="_blank" rel="noopener noreferrer">
                              {name}:{line}
                            </a>
                          ) : <span>{name}:{line}</span>}
                        </li>
                      ))}
                    </ul>
                    <small className={styles.graphPath} title={file}>{file}</small>
                  </div>
                  {facts && (
                    <div className={styles.graphFacts}>
                      <ImpactFacts kind="endpoints" facts={facts.endpoints} />
                      <ImpactFacts kind="crons" facts={facts.crons} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : <p className={styles.muted}>{t("noSymbolCallers")}</p>}
      </div>
      {!data.caller_file_facts && (impact.endpoints_affected.length > 0 || impact.crons_affected.length > 0) && (
        <div className={styles.graphOverview}>
          <span>{t("graph.symbolFacts")}</span>
          <ImpactFacts kind="endpoints" facts={impact.endpoints_affected} />
          <ImpactFacts kind="crons" facts={impact.crons_affected} />
        </div>
      )}
      {callersByFile.size > 0 && (
        <ul className={styles.graphLegend} aria-label={t("graph.legend")}>
          <li data-kind="symbol">{t("graph.symbol")}</li>
          <li data-kind="caller">{t("graph.callerFiles")}</li>
          {impact.endpoints_affected.length > 0 && <li data-kind="endpoint">{t("facts.endpoints")}</li>}
          {impact.crons_affected.length > 0 && <li data-kind="cron">{t("facts.crons")}</li>}
        </ul>
      )}
    </div>
  );
}

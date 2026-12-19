"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { L06Experiment, L06Start } from "@devdigest/shared";
import { Button } from "@devdigest/ui";
import { evalTime, evalVersion } from "@/components/evals/eval-format";
import styles from "@/components/evals/evals.module.css";
import { l06Active, useL06Experiment, useL06Settings, useStartL06Experiment } from "@/lib/hooks/l06";

const settingsHref = "/settings/live-sensitivity";
const setCounts = Array.from({ length: 10 }, (_, index) => index + 1);
const usd = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 8,
});

export function LiveSensitivity() {
  const t = useTranslations("l06");
  const settings = useL06Settings();
  const run = useL06Experiment();
  const start = useStartL06Experiment();
  const [sets, setSets] = useState(1);
  const pendingRequest = useRef<L06Start>(null);
  const savedSettings = settings.data?.settings;
  const model = savedSettings?.model;
  const experiment = run.data?.experiment;
  const canStart = settings.data?.canEdit && model && run.isSuccess && !l06Active(experiment);
  const loadFailure = settings.error ?? run.error;

  return <section className={styles.card + " " + styles.stack} aria-labelledby="live-sensitivity-heading">
    <header className={styles.heading}>
      <h2 id="live-sensitivity-heading">{t("title")}</h2>
      <Link href={settingsHref}>{t("settingsLink")}</Link>
    </header>
    <p className={styles.muted}>{t("dashboardIntro")}</p>
    {settings.isPending && <p role="status">{t("settingsLoading")}</p>}
    {run.isPending && <p role="status">{t("loadingExperiment")}</p>}
    {loadFailure && <p role="alert">{loadFailure.message}{" "}
      <Button type="button" size="sm" onClick={() => { void settings.refetch(); void run.refetch(); }}>{t("retry")}</Button>
    </p>}
    {settings.isSuccess && !model && <p>{t("configure")}</p>}
    {canStart && savedSettings && <form className={styles.heading} onSubmit={(event) => {
      event.preventDefault();
      if (start.isPending) return;
      pendingRequest.current ??= { requestId: crypto.randomUUID(), sets };
      start.mutate(pendingRequest.current, { onSuccess: () => { pendingRequest.current = null; } });
    }}>
      <p>{t("limits", {
        provider: model.provider, model: model.model, cost: usd.format(savedSettings.maxCostUsd),
        requests: savedSettings.maxRequests,
      })}</p>
      <div className={styles.actions}>
        <label>{t("sets")}{" "}<select value={sets} disabled={start.isPending} onChange={(event) => {
          setSets(Number(event.target.value));
          pendingRequest.current = null;
          start.reset();
        }}>
          {setCounts.map((count) => <option key={count} value={count}>{count}</option>)}
        </select></label>
        <Button type="submit" kind="primary" loading={start.isPending}>{t("start")}</Button>
      </div>
    </form>}
    {start.isError && <p role="alert">{start.error.message}</p>}
    {run.isSuccess && !experiment && <p>{t("empty")}</p>}
    {experiment && <ExperimentResult experiment={experiment} />}
  </section>;
}

function ExperimentResult({ experiment }: { experiment: L06Experiment }) {
  const t = useTranslations("l06");
  const { settings, attempts, results } = experiment;
  const counted = attempts.filter(({ state }) => state === "charged" || state === "uncertain").length;
  const confirmed = attempts.filter(({ dispatched }) => dispatched === true).length;
  const reserved = attempts.filter(({ state }) => state === "reserved").length;
  const uncertain = attempts.filter(({ state }) => state === "uncertain").length;
  const knownCharges = attempts.filter(({ costUsd }) => costUsd !== null);
  const estimates = knownCharges.filter(({ costSource }) => costSource === "estimate").length;
  const knownCost = knownCharges.reduce((sum, { costUsd }) => sum + (costUsd ?? 0), 0);
  const committedCost = attempts.reduce((sum, { state, boundUsd }) =>
    state === "released" ? sum : sum + boundUsd, 0);
  const rate = (numerator: number, denominator: number) => denominator === 0
    ? t("undefinedRatio") : `${numerator}/${denominator}`;

  return <div className={styles.stack}>
    <h3>{t("latest")}</h3>
    <p role="status">{t(`status.${experiment.status}`)} · {evalTime(experiment.completedAt ?? experiment.createdAt)}
      {experiment.reason && <> · {experiment.reason}</>}
    </p>
    <dl className={styles.source}>
      <dt>{t("runId")}</dt><dd className={styles.mono}>{experiment.id}</dd>
      <dt>{t("pinnedModel")}</dt><dd className={styles.mono}>{settings.model.provider} / {settings.model.model}</dd>
      <dt>{t("setsRequested")}</dt><dd>{experiment.requestedSets}</dd>
      <dt>{t("countedAttempts")}</dt><dd>{counted} / {settings.maxRequests}</dd>
      <dt>{t("confirmedAttempts")}</dt><dd>{confirmed}</dd>
      {reserved > 0 && <><dt>{t("reservedAttempts")}</dt><dd>{reserved}</dd></>}
      {uncertain > 0 && <><dt>{t("uncertainAttempts")}</dt><dd>{uncertain}</dd></>}
      <dt>{t("knownCost")}</dt><dd>{uncertain > 0 && knownCharges.length === 0 ? t("missing") : usd.format(knownCost)}</dd>
      {estimates > 0 && <><dt>{t("estimatedCharges")}</dt><dd>{estimates}</dd></>}
      <dt>{t("committedCost")}</dt><dd>{usd.format(committedCost)} / {usd.format(settings.maxCostUsd)}</dd>
      <dt>{t("datasetVersion")}</dt><dd title={experiment.datasetVersion}>{evalVersion(experiment.datasetVersion)}</dd>
      <dt>{t("scorerVersion")}</dt><dd>{experiment.scorerVersion}</dd>
    </dl>
    {results.length > 0 && <div className={styles.scroller}><table className={styles.table}>
      <caption>{t("results")}</caption>
      <thead><tr>
        <th scope="col">{t("set")}</th><th scope="col">{t("condition")}</th><th scope="col">{t("promptHash")}</th>
        <th scope="col">{t("recall")}</th><th scope="col">{t("precision")}</th><th scope="col">{t("grounding")}</th>
        <th scope="col">{t("invalid")}</th><th scope="col">{t("passed")}</th>
      </tr></thead>
      <tbody>{results.map(({ set, condition, promptVersion, metrics }) => <tr key={`${set}-${condition}`}>
        <td>{set}</td><th scope="row">{t(`prompts.${condition}`)}</th>
        <td title={promptVersion}>{evalVersion(promptVersion)}</td>
        <td>{rate(metrics.matched, metrics.matched + metrics.missed)}</td>
        <td>{rate(metrics.matched, metrics.matched + metrics.forbidden)}</td>
        <td>{rate(metrics.grounded, metrics.grounded + metrics.dropped)}</td>
        <td>{metrics.dropped}</td><td>{rate(metrics.casesPassed, metrics.casesScored)}</td>
      </tr>)}</tbody>
    </table></div>}
  </div>;
}

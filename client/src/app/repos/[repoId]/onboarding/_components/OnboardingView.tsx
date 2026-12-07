"use client";

import { useState } from "react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import { AppShell } from "@/components/app-shell";
import { useActiveRepo, useRepoNotFound } from "@/lib/repo-context";
import { isActiveAttempt, useGenerateOnboarding, useOnboardingTour } from "@/lib/hooks/onboarding";
import { useRepoResync } from "@/lib/hooks/repo-resync";
import { ApiError } from "@/lib/api";
import { TourSections } from "./TourSections";
import styles from "./tour.module.css";

export function OnboardingView({ repoId }: { repoId: string }) {
  const t = useTranslations("onboardingTour");
  const { activeRepo } = useActiveRepo();
  const missing = useRepoNotFound(repoId) || repoId === "_";
  const repoName = activeRepo?.id === repoId ? activeRepo.full_name : undefined;

  return (
    <AppShell frameClassName={styles.frame} crumb={[
      { label: t("workspace") }, ...(repoName ? [{ label: repoName }] : []), { label: t("title") },
    ]}>
      {missing ? (
        <div className={styles.page}><h1>{t("title")}</h1><MissingRepository /></div>
      ) : <RepositoryTour repoId={repoId} repoName={repoName} />}
    </AppShell>
  );
}

function MissingRepository() {
  const t = useTranslations("onboardingTour");
  return <div className={styles.state}><p>{t("selectRepo")}</p><Link href="/onboarding">{t("addRepo")}</Link></div>;
}

function RepositoryTour({ repoId, repoName }: { repoId: string; repoName?: string }) {
  const t = useTranslations("onboardingTour");
  const format = useFormatter();
  const query = useOnboardingTour(repoId);
  const generate = useGenerateOnboarding(repoId);
  const data = query.data;
  const saved = data?.saved?.status === "ready" ? data.saved : null;
  const active = isActiveAttempt(data?.attempt);
  const failed = data?.attempt?.status === "failed";
  const eligible = data?.readiness === "ready" || data?.readiness === "partial";
  const rejectedIndex = generate.error instanceof ApiError && generate.error.code === "index_unavailable";
  const canResync = Boolean(data?.can_generate && (data.readiness === "failed" || data.readiness === "unavailable" || rejectedIndex));
  const resync = useRepoResync(repoId, canResync, query.refetch);
  const [shareStatus, setShareStatus] = useState<"shareSuccess" | "shareFailure">();

  async function shareTour() {
    try {
      await navigator.clipboard.writeText(new URL(`/repos/${encodeURIComponent(repoId)}/onboarding`, window.location.origin).href);
      setShareStatus("shareSuccess");
    } catch {
      setShareStatus("shareFailure");
    }
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1>{repoName ? t.rich("repositoryTitle", {
          repository: repoName, repo: (name) => <span className="mono">{name}</span>,
        }) : t("title")}</h1>
        <div className={styles.actions}>
          {data?.can_generate && (
            <Button kind={data.saved ? "secondary" : "primary"} icon={data.saved ? "RefreshCw" : "Sparkles"}
              type="button" loading={active || generate.isPending}
              disabled={!eligible || resync.busy} onClick={() => generate.mutate()}>
              {failed ? t("retry") : data.saved ? t("regenerate") : t("generate")}
            </Button>
          )}
          {saved && <Button icon="Link" type="button" onClick={shareTour}>{t("share")}</Button>}
        </div>
      </header>
      {shareStatus && <p className={styles.feedback} role="status">{t(shareStatus)}</p>}
      {query.isPending && <p role="status">{t("loading")}</p>}
      {query.isError && (query.error instanceof ApiError && query.error.status === 404 ? <MissingRepository /> :
        <div className={styles.state}>
          <p role="alert">{t("loadError")}</p>
          <Button type="button" onClick={() => void query.refetch()}>{t("retryLoad")}</Button>
        </div>
      )}
      {data && (
        <div className={styles.notices}>
          {active && <p role="status">{t(data.attempt?.status === "queued" ? "queued" : "running")}</p>}
          {failed && <p role="status">{t("failed")} <Link href="/settings/models">{t("settings")}</Link></p>}
          {generate.isError && <p role="alert">{t("requestFailed")}</p>}
          {data.readiness === "disabled" && <p>{t("disabled")}</p>}
          {data.readiness === "publishing" && <p role="status">{t("publishing")}</p>}
          {data.readiness === "unavailable" && <p>{t("unavailable")}</p>}
          {data.readiness === "failed" && <p>{t("indexFailed")}</p>}
          {data.readiness === "partial" && !saved?.tour.partial && <p>{t("partialReady")}</p>}
          {saved?.tour.partial && <p>{t("partial")}</p>}
          {saved && data.current_revision && data.current_revision !== saved.tour.revision && <p>{t("stale")}</p>}
          {canResync && <Button icon="RefreshCw" size="sm" type="button" loading={resync.busy} onClick={resync.start}>{t("resync")}</Button>}
          {resync.busy && <p role="status">{t("syncing")}</p>}
          {(resync.phase === "failed" || resync.phase === "timeout") && <p role="alert">{t("syncFailed")}</p>}
        </div>
      )}
      {saved && (
        <>
          <dl className={styles.metadata}>
            <div><dt>{t("branch")}</dt><dd>{saved.tour.branch}</dd></div>
            <div><dt>{t("revision")}</dt><dd><code title={saved.tour.revision}>{saved.tour.revision.slice(0, 8)}</code></dd></div>
            <div><dt>{t("generated")}</dt><dd><time dateTime={saved.generated_at}>
              {format.dateTime(new Date(saved.generated_at), { dateStyle: "medium", timeStyle: "short" })}
            </time></dd></div>
            {saved.tour.indexed_files !== null && <div><dt>{t("indexedFiles")}</dt><dd>{format.number(saved.tour.indexed_files)}</dd></div>}
          </dl>
          <TourSections key={saved.generated_at} tour={saved.tour} repoName={repoName} />
        </>
      )}
      {data?.saved?.status === "regeneration_required" && <div className={styles.state}><p>{t("legacy")}</p></div>}
      {data && !data.saved && !active && (
        <div className={styles.state}>
          <h2>{t("emptyTitle")}</h2>
          <p>{t(data.can_generate ? "empty" : "viewer")}</p>
        </div>
      )}
    </div>
  );
}

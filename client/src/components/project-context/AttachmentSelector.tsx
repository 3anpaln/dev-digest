"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import type { ProjectContextEstimate, ProjectContextTargetType } from "@devdigest/shared";
import { useActiveRepo } from "@/lib/repo-context";
import {
  useProjectContextCatalog,
  useProjectContextDocument,
  useProjectContextEstimate,
  useProjectContextSelection,
  useSaveProjectContextSelection,
} from "@/lib/hooks/project-context";
import { DocumentCatalog, DocumentType } from "./DocumentCatalog";
import { DocumentPreview } from "./DocumentPreview";
import { ContextDialog } from "./ContextDialog";
import styles from "./project-context.module.css";

interface AttachmentSelectorProps {
  targetType: ProjectContextTargetType;
  targetId: string;
  model?: string;
  provider?: string;
  skillIds?: string[];
}

export function AttachmentSelector(props: AttachmentSelectorProps) {
  const { repoId, reposLoaded, activeRepo } = useActiveRepo();
  const t = useTranslations("context");
  if (!repoId || (reposLoaded && !activeRepo)) return <p>{t("noProject")}</p>;
  return <ProjectAttachmentSelector key={`${repoId}:${props.targetType}:${props.targetId}`} repoId={repoId} {...props} />;
}

export function ProjectAttachmentSelector({ repoId, targetType, targetId, model, provider, skillIds }: AttachmentSelectorProps & { repoId: string }) {
  const t = useTranslations("context");
  const heading = useId();
  const catalog = useProjectContextCatalog(repoId);
  const selection = useProjectContextSelection(repoId, targetType, targetId);
  const save = useSaveProjectContextSelection(repoId, targetType, targetId);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const revision = catalog.data?.revision;
  const paths = draft ?? selection.data?.paths ?? [];
  const selected = new Set(paths);
  const available = new Map(catalog.data?.documents.map(({ path, type }) => [path, type]));
  const isAgent = targetType === "agent";
  const estimate = useProjectContextEstimate(repoId, revision, {
    paths, model, provider, agentId: isAgent ? targetId : undefined, skillIds,
  }, selection.data !== undefined && (isAgent || paths.length > 0));
  const preview = useProjectContextDocument(repoId, revision, previewPath, model);
  const issues = new Map(estimate.data?.issues.map(({ path, message }) => [path, message]));
  const disabled = !catalog.data?.can_edit || !selection.data || save.isPending;
  const dirty = Boolean(draft && selection.data && (
    paths.length !== selection.data.paths.length || paths.some((path, index) => path !== selection.data.paths[index])
  ));

  function changePaths(next: string[]) {
    setDraft(next);
    save.reset();
  }

  function move(index: number, offset: -1 | 1, button: HTMLButtonElement) {
    const destination = index + offset;
    if (disabled || destination < 0 || destination >= paths.length) return;
    const next = [...paths];
    const path = paths[index];
    if (path === undefined) return;
    next.splice(index, 1);
    next.splice(destination, 0, path);
    changePaths(next);
    setAnnouncement(t("moved", { path, position: destination + 1, total: next.length }));
    requestAnimationFrame(() => { if (button.isConnected) button.focus(); });
  }

  return (
    <section className={styles.stack} aria-labelledby={heading}>
      <h2 id={heading}>{t(isAgent ? "title" : "skillTitle")}</h2>
      <p className={styles.muted}>{t("untrusted")}</p>
      {catalog.data?.can_edit === false && <p>{t("readonly")}</p>}
      {selection.isError && (
        <p role="alert">{t("loadSelectionError")} {selection.error.message}{" "}
          <Button type="button" size="sm" onClick={() => void selection.refetch()}>{t("retry")}</Button>
        </p>
      )}
      <div className={styles.actions} aria-live="polite">
        {selection.data && <span>{catalog.data
          ? t("totals", { attached: paths.length, available: catalog.data.documents.length })
          : t("selectedTotal", { attached: paths.length })}</span>}
        {!isAgent && selection.data && paths.length === 0 && <span>{t("tokens", { count: 0 })}</span>}
        {estimate.isFetching && !estimate.data && <span>{t("counting")}</span>}
        {estimate.data && <span>{t(estimate.data.estimated ? "estimatedTokens" : "tokens", { count: estimate.data.tokens })}</span>}
        {(estimate.isError || catalog.isError || selection.isError) && <span>{t("estimateUnavailable")}</span>}
      </div>
      {estimate.isError && <p role="alert" className={styles.notice}>{estimate.error.message}</p>}
      <p className={styles.muted}>{t(isAgent ? "inherited" : "basis")}</p>
      {estimate.data && <EstimateFeedback estimate={estimate.data} selected={selected} revision={revision} />}
      <h3>{t("promptOrder")}</h3>
      {selection.data && paths.length === 0 && <p>{t("noAttachments")}</p>}
      <ol className={styles.rows} aria-label={t("promptOrder")}>
        {paths.map((path, index) => {
          const type = available.get(path);
          const issue = issues.get(path);
          return (
            <li key={path} className={styles.row}>
              <span className={`mono ${styles.path}`}>{index + 1}. {path}</span>
              {type && <DocumentType type={type} />}
              {catalog.data && !type && !issue && (
                <span className={styles.muted}>{t(catalog.data.capped ? "outsideCatalog" : "unavailable")}</span>
              )}
              <Button size="sm" type="button" aria-label={t("previewAttachedPath", { path })} onClick={() => setPreviewPath(path)}>{t("preview")}</Button>
              <Button size="sm" type="button" icon="ArrowUp" aria-label={t("moveUp", { path })}
                aria-disabled={disabled || index === 0} onClick={(event) => move(index, -1, event.currentTarget)} />
              <Button size="sm" type="button" icon="ArrowDown" aria-label={t("moveDown", { path })}
                aria-disabled={disabled || index === paths.length - 1} onClick={(event) => move(index, 1, event.currentTarget)} />
              <Button size="sm" type="button" icon="X" aria-label={t("detach", { path })}
                onClick={() => changePaths(paths.filter((item) => item !== path))} disabled={disabled} />
              {issue && <span role="alert" className={styles.notice}>{issue}</span>}
            </li>
          );
        })}
      </ol>
      <span role="status" className={styles.srOnly}>{announcement}</span>
      <DocumentCatalog catalog={catalog} listLabel={t("title")} renderDocument={({ path, type }) => (
        <>
          <label className={styles.check}>
            <input type="checkbox" checked={selected.has(path)} disabled={disabled} aria-label={t("attach", { path })}
              onChange={({ target }) => changePaths(target.checked ? [...paths, path] : paths.filter((item) => item !== path))} />
            <span className={`mono ${styles.path}`}>{path}</span>
          </label>
          <DocumentType type={type} />
          <Button type="button" size="sm" aria-label={t("previewPath", { path })} onClick={() => setPreviewPath(path)}>{t("preview")}</Button>
        </>
      )} />
      <div className={styles.actions}>
        <Button type="button" kind="primary" disabled={disabled || !dirty} onClick={() => {
          save.mutate(paths, { onSuccess: () => setDraft(null) });
        }}>{t(save.isPending ? "saving" : "saveAttachments")}</Button>
        {save.isSuccess && <span role="status">{t("savedAttachments")}</span>}
        {save.isError && <span role="alert">{save.error.message}</span>}
      </div>
      {previewPath && (
        <ContextDialog title={previewPath} onClose={() => setPreviewPath(null)}>
          <DocumentPreview document={preview} />
        </ContextDialog>
      )}
    </section>
  );
}

function EstimateFeedback({ estimate, selected, revision }: { estimate: ProjectContextEstimate; selected: Set<string>; revision?: string }) {
  const t = useTranslations("context");
  const { tokens, advisory_threshold: threshold, input_limit: inputLimit } = estimate;
  return (
    <>
      {estimate.revision && estimate.revision !== revision && <p className={styles.muted}>{t("published", { revision: estimate.revision })}</p>}
      {inputLimit === null && <p className={styles.muted}>{t("budgetUnknown")}</p>}
      {threshold !== null && tokens > threshold && <p role="status" className={styles.notice}>{t("budgetWarning", { count: tokens, threshold })}</p>}
      {inputLimit !== null && tokens > inputLimit && <p role="alert" className={styles.notice}>{t("budgetExceeded", { count: tokens, limit: inputLimit })}</p>}
      {estimate.issues.filter(({ path }) => !selected.has(path)).map(({ path, message }) => (
        <p key={path} role="alert" className={styles.notice}>{path} · {message}</p>
      ))}
    </>
  );
}

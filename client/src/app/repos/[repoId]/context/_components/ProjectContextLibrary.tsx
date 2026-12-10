"use client";

import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Badge, Button } from "@devdigest/ui";
import type { ProjectContextDraft } from "@devdigest/shared";
import { DocumentCatalog } from "@/components/project-context/DocumentCatalog";
import { DocumentPreview } from "@/components/project-context/DocumentPreview";
import shared from "@/components/project-context/project-context.module.css";
import {
  useProjectContextLibrary,
  useProjectContextDocument,
  useProjectContextDrafts,
  useReindexProjectContext,
} from "@/lib/hooks/project-context";
import { useRepoNotFound } from "@/lib/repo-context";
import { DraftEditor, type DraftState } from "./DraftEditor";
import { NewDraftDialog } from "./NewDraftDialog";
import styles from "./library.module.css";

export function ProjectContextLibrary({ repoId }: { repoId: string }) {
  const t = useTranslations("context");
  const unavailable = useRepoNotFound(repoId);
  if (repoId === "_" || unavailable) return <p className={styles.detail}>{t("noProject")}</p>;
  return <Library key={repoId} repoId={repoId} />;
}

function Library({ repoId }: { repoId: string }) {
  const t = useTranslations("context");
  const format = useFormatter();
  const [path, setPath] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [newMode, setNewMode] = useState<"new" | "upload" | null>(null);
  const catalog = useProjectContextLibrary(repoId);
  const reindex = useReindexProjectContext(repoId);
  const drafts = useProjectContextDrafts(repoId);
  const published = new Set(catalog.data?.documents.map((entry) => entry.path));
  const publishedPath = path && published.has(path) ? path : null;
  const preview = useProjectContextDocument(repoId, catalog.data?.revision, publishedPath);
  const summary = catalog.data?.summary;
  const draftPaths = new Set(drafts.data?.map((entry) => entry.path));
  const selectedSavedDraft = drafts.data?.find((entry) => entry.path === path);
  const canEdit = catalog.data?.can_edit === true;
  const dirty = draft?.dirty === true;

  useEffect(() => {
    if (!dirty) return;
    function beforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty]);

  function keepEdit() {
    return dirty && !window.confirm(t("discard"));
  }

  function openPublished(next: string) {
    if (keepEdit()) return;
    setDraft(null);
    setPath(next);
  }

  function openSavedDraft(saved: ProjectContextDraft) {
    if (draft?.value.path === saved.path || keepEdit()) return;
    setDraft({ value: saved, dirty: false });
    setPath(null);
  }

  function editPublished() {
    if (!preview.data) return;
    if (selectedSavedDraft) {
      openSavedDraft(selectedSavedDraft);
      return;
    }
    const { path: draftPath, content, revision } = preview.data;
    setDraft({ value: { path: draftPath, content, base_revision: revision, version: null }, dirty: false });
    setPath(null);
  }

  return (
    <div className={styles.layout}>
      <aside className={`${styles.library} ${shared.stack}`} aria-label={t("title")}>
        <h1>{t("title")}</h1>
        {canEdit && <div className={shared.actions}>
          <Button kind="primary" size="sm" icon="Plus" onClick={() => { if (!keepEdit()) setNewMode("new"); }}>{t("newDocument")}</Button>
          <Button size="sm" icon="Upload" onClick={() => { if (!keepEdit()) setNewMode("upload"); }}>{t("upload")}</Button>
        </div>}
        {catalog.data?.can_edit === false && <p>{t("readonly")}</p>}
        <DocumentCatalog catalog={catalog} listLabel={t("title")} libraryRefresh={{
          run: () => reindex.mutate(), pending: reindex.isPending, error: reindex.error,
        }} renderDocument={({ path: documentPath, used_by }) => (
          <>
            <button className={`mono ${shared.path}`} type="button" aria-current={path === documentPath ? "true" : undefined}
              onClick={() => openPublished(documentPath)}>{documentPath}</button>
            {draftPaths.has(documentPath) && <Badge color="var(--text-secondary)">{t("draft")}</Badge>}
            {used_by && (
              <div className={styles.usage}>
                {used_by.length ? (
                  <details>
                    <summary>{t("usedBy", { count: used_by.length })}</summary>
                    <ul>{used_by.map(({ id, name }) => <li key={id}>{name}</li>)}</ul>
                  </details>
                ) : t("usedBy", { count: 0 })}
              </div>
            )}
          </>
        )} />
        {drafts.isError && <p role="alert">{drafts.error.message}{" "}<Button size="sm" onClick={() => void drafts.refetch()}>{t("retry")}</Button></p>}
        {Boolean(drafts.data?.length) && (
          <section className={shared.stack} aria-label={t("savedDrafts")}>
            <h2>{t("savedDrafts")}</h2>
            <ul className={shared.rows}>
              {drafts.data?.map((saved) => (
                <li className={shared.row} key={saved.path} data-active={draft?.value.path === saved.path}>
                  <button className={`mono ${shared.path}`} type="button" aria-label={t("openDraft", { path: saved.path })}
                    aria-current={draft?.value.path === saved.path ? "true" : undefined} onClick={() => openSavedDraft(saved)}>{saved.path}</button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {summary && (
          <footer className={styles.footer} aria-live="polite">
            <span>{t("documentCount", { count: published.size })}</span>
            <span>{summary.counted_documents === published.size
              ? t("estimatedTokens", { count: summary.total_tokens })
              : t("partialTokens", { count: summary.total_tokens, documents: summary.counted_documents })}</span>
            <time dateTime={summary.updated_at}>{t("lastUpdated", {
              date: format.dateTime(new Date(summary.updated_at), { dateStyle: "medium", timeStyle: "short" }),
            })}</time>
          </footer>
        )}
      </aside>
      <section className={styles.detail}>
        {draft ? (
          <DraftEditor key={draft.value.path} repoId={repoId} draft={draft} canEdit={canEdit} onChange={setDraft}
            publishedRevision={published.has(draft.value.path) ? catalog.data?.revision : undefined}
            onPublished={published.has(draft.value.path) ? () => openPublished(draft.value.path) : undefined} />
        ) : publishedPath ? (
          <div className={shared.stack}>
            <div className={shared.actions}>
              <h2 className={`mono ${shared.path}`}>{path}</h2>
              <Badge color="var(--text-secondary)">{t("preview")}</Badge>
              {canEdit && <Button size="sm" disabled={!preview.data || drafts.isPending} onClick={editPublished}>{t("edit")}</Button>}
            </div>
            {selectedSavedDraft && <p className={shared.muted}>{t("draft")}</p>}
            <DocumentPreview document={preview} />
          </div>
        ) : <p className={shared.muted}>{t("pickDocument")}</p>}
      </section>
      {newMode && <NewDraftDialog repoId={repoId} mode={newMode} publishedPaths={published} onClose={() => setNewMode(null)} onOpen={(value) => {
        setDraft({ value, dirty: true });
        setPath(null);
        setNewMode(null);
      }} />}
    </div>
  );
}

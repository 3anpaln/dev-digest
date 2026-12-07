"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Badge, Button } from "@devdigest/ui";
import type { ProjectContextDraft } from "@devdigest/shared";
import { DocumentCatalog, DocumentType } from "@/components/project-context/DocumentCatalog";
import { DocumentPreview } from "@/components/project-context/DocumentPreview";
import shared from "@/components/project-context/project-context.module.css";
import {
  useProjectContextCatalog,
  useProjectContextDocument,
  useProjectContextDrafts,
} from "@/lib/hooks/project-context";
import { useRepoNotFound } from "@/lib/repo-context";
import { DraftEditor, type DraftState } from "./DraftEditor";
import { NewDraftDialog } from "./NewDraftDialog";
import styles from "./library.module.css";

export function ProjectContextLibrary({ repoId }: { repoId: string }) {
  const t = useTranslations("context");
  const unavailable = useRepoNotFound(repoId);
  if (repoId === "_" || unavailable) return <p className={styles.detail}>{t("noProject")}</p>;
  return <Library repoId={repoId} />;
}

function Library({ repoId }: { repoId: string }) {
  const t = useTranslations("context");
  const [path, setPath] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [newMode, setNewMode] = useState<"new" | "upload" | null>(null);
  const catalog = useProjectContextCatalog(repoId);
  const drafts = useProjectContextDrafts(repoId);
  const preview = useProjectContextDocument(repoId, catalog.data?.revision, path);
  const published = new Set(catalog.data?.documents.map((entry) => entry.path));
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
        <DocumentCatalog catalog={catalog} listLabel={t("title")} renderDocument={({ path: documentPath, type }) => (
          <>
            <button className={`mono ${shared.path}`} type="button" aria-current={path === documentPath ? "true" : undefined}
              onClick={() => openPublished(documentPath)}>{documentPath}</button>
            <DocumentType type={type} />
            {draftPaths.has(documentPath) && <Badge color="var(--text-secondary)">{t("draft")}</Badge>}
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
      </aside>
      <section className={styles.detail}>
        {draft ? (
          <DraftEditor key={draft.value.path} repoId={repoId} draft={draft} canEdit={canEdit} onChange={setDraft}
            publishedRevision={published.has(draft.value.path) ? catalog.data?.revision : undefined}
            onPublished={published.has(draft.value.path) ? () => openPublished(draft.value.path) : undefined} />
        ) : path ? (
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

"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Badge, Button, Markdown } from "@devdigest/ui";
import type { ProjectContextDraftInput } from "@devdigest/shared";
import { ApiError } from "@/lib/api";
import { getProjectContextDraft, useSaveProjectContextDraft } from "@/lib/hooks/project-context";
import shared from "@/components/project-context/project-context.module.css";
import styles from "./library.module.css";

export interface DraftState {
  value: ProjectContextDraftInput;
  dirty: boolean;
}

export function DraftEditor({ repoId, draft, publishedRevision, canEdit, onChange, onPublished }: {
  repoId: string;
  draft: DraftState;
  publishedRevision?: string;
  canEdit: boolean;
  onChange: (next: DraftState) => void;
  onPublished?: () => void;
}) {
  const t = useTranslations("context");
  const save = useSaveProjectContextDraft(repoId);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const { value, dirty } = draft;
  const conflict = save.error instanceof ApiError && save.error.status === 409;

  async function reconcile() {
    setResolving(true);
    setResolveError(null);
    try {
      const latest = await getProjectContextDraft(repoId, value.path);
      onChange({ value: { ...value, version: latest.version }, dirty: true });
      save.reset();
    } catch (error) {
      setResolveError(error instanceof Error ? error.message : t("loadError"));
    } finally {
      setResolving(false);
    }
  }

  return (
    <div className={shared.stack}>
      <div className={shared.actions}>
        <h2 className={`mono ${shared.path}`}>{value.path}</h2>
        <Badge color="var(--text-secondary)">{t("draft")}</Badge>
        {dirty && <Badge color="var(--accent-text)">{t("unsaved")}</Badge>}
      </div>
      <p className={shared.muted}>{value.base_revision ? t("draftBasedOn", { revision: value.base_revision }) : t("newDraft")}</p>
      {publishedRevision && <p className={shared.muted}>{t("published", { revision: publishedRevision })}</p>}
      <div className={shared.actions}>
        <Button size="sm" aria-pressed={mode === "preview"} onClick={() => setMode("preview")}>{t("preview")}</Button>
        <Button size="sm" aria-pressed={mode === "edit"} onClick={() => setMode("edit")}>{t("edit")}</Button>
        {onPublished && <Button size="sm" onClick={onPublished}>{t("viewPublished")}</Button>}
      </div>
      {mode === "edit" ? (
        <label className={shared.stack}>{t("markdownSource")}
          <textarea className={`${shared.input} ${styles.source} mono`} value={value.content} readOnly={!canEdit}
            disabled={save.isPending || resolving} spellCheck={false} onChange={(event) => {
              onChange({ value: { ...value, content: event.target.value }, dirty: true });
            }} />
        </label>
      ) : (
        <div className={shared.markdown}>
          {value.content ? <Markdown skipHtml>{value.content}</Markdown> : <p>{t("emptyDocument")}</p>}
        </div>
      )}
      <div className={shared.actions}>
        <Button kind="primary" disabled={!canEdit || !dirty || save.isPending || conflict || resolving} onClick={() => {
          save.mutate(value, { onSuccess: (saved) => onChange({ value: saved, dirty: false }) });
        }}>{t(save.isPending ? "saving" : "saveDraft")}</Button>
        <Button onClick={() => downloadDraft(value)}>{t("downloadDraft")}</Button>
        {save.isSuccess && !dirty && <span role="status">{t("draftSaved")}</span>}
      </div>
      {save.isError && <p role="alert" className={shared.notice}>{save.error.message}</p>}
      {resolveError && <p role="alert" className={shared.notice}>{resolveError}</p>}
      {conflict && <Button disabled={resolving || !canEdit} onClick={() => void reconcile()}>{t("reconcile")}</Button>}
      <p className={shared.muted}>{t("manualPublication")}</p>
    </div>
  );
}

function downloadDraft({ path, content }: ProjectContextDraftInput) {
  const href = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = href;
  link.download = path.split("/").at(-1) ?? path;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

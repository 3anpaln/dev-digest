"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@devdigest/ui";
import type { ProjectContextDraftInput } from "@devdigest/shared";
import { ContextDialog } from "@/components/project-context/ContextDialog";
import { validateProjectContextDraftPath } from "@/lib/hooks/project-context";
import shared from "@/components/project-context/project-context.module.css";

const uploadLimit = 256 * 1024;

export function NewDraftDialog({ repoId, mode, publishedPaths, onClose, onOpen }: {
  repoId: string;
  mode: "new" | "upload";
  publishedPaths: Set<string>;
  onClose: () => void;
  onOpen: (input: ProjectContextDraftInput) => void;
}) {
  const t = useTranslations("context");
  const [path, setPath] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const uploading = mode === "upload";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!path.endsWith(".md")) return setError(t("invalidPath"));
    if (publishedPaths.has(path)) return setError(t("publishedConflict"));
    if (uploading && (!file || !file.name.endsWith(".md") || file.size > uploadLimit)) return setError(t("unsupportedUpload"));

    setWorking(true);
    setError(null);
    let content = "";
    if (file) {
      try {
        content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
      } catch {
        setError(t("unsupportedUpload"));
        setWorking(false);
        return;
      }
    }
    try {
      const destination = await validateProjectContextDraftPath(repoId, path);
      onOpen({ path: destination.path, content, base_revision: null, version: null });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("invalidPath"));
    } finally {
      setWorking(false);
    }
  }

  return (
    <ContextDialog title={t(uploading ? "upload" : "newDocument")} onClose={() => { if (!working) onClose(); }}>
      <form className={shared.stack} onSubmit={(event) => void submit(event)}>
        {uploading && (
          <label>{t("markdownFile")}
            <input className={shared.input} type="file" accept=".md,text/markdown" required disabled={working} onChange={(event) => {
              const selected = event.target.files?.[0] ?? null;
              setFile(selected);
              if (selected && !path) setPath(selected.name);
              setError(null);
            }} />
          </label>
        )}
        <label>{t("path")}
          <input className={shared.input} type="text" required disabled={working} placeholder="specs/example.md" value={path}
            onChange={(event) => { setPath(event.target.value); setError(null); }} />
        </label>
        {error && <p role="alert" className={shared.notice}>{error}</p>}
        <div className={shared.actions}>
          <Button type="submit" kind="primary" disabled={working}>{t(working ? "validating" : "continue")}</Button>
          <Button type="button" disabled={working} onClick={onClose}>{t("cancel")}</Button>
        </div>
      </form>
    </ContextDialog>
  );
}

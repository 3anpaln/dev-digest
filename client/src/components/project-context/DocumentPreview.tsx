"use client";

import { useTranslations } from "next-intl";
import { Markdown } from "@devdigest/ui";
import type { ProjectContextDocument } from "@devdigest/shared";
import { useProjectContextDocument } from "@/lib/hooks/project-context";
import styles from "./project-context.module.css";

export function DocumentPreview({ document }: { document: ReturnType<typeof useProjectContextDocument> }) {
  const t = useTranslations("context");
  if (document.isPending) return <p role="status">{t("loadingPreview")}</p>;
  if (document.isError) return <p role="alert">{document.error.message}</p>;
  return <PublishedPreview document={document.data} />;
}

function PublishedPreview({ document }: { document: ProjectContextDocument }) {
  const t = useTranslations("context");
  const { revision, tokens, estimated, content } = document;
  return (
    <div className={styles.stack}>
      <p className={styles.muted}>{t("published", { revision })} · {t(estimated ? "estimatedTokens" : "tokens", { count: tokens })}</p>
      <div className={styles.markdown}>
        {content ? <Markdown skipHtml>{content}</Markdown> : <p>{t("emptyDocument")}</p>}
      </div>
    </div>
  );
}

"use client";

import { useDeferredValue, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Badge, Button } from "@devdigest/ui";
import type { ProjectContextCatalog } from "@devdigest/shared";
import { useProjectContextCatalog } from "@/lib/hooks/project-context";
import styles from "./project-context.module.css";

const pageSize = 100;
type CatalogEntry = ProjectContextCatalog["documents"][number];

export function DocumentCatalog({ catalog, renderDocument, listLabel }: {
  catalog: ReturnType<typeof useProjectContextCatalog>;
  renderDocument: (document: CatalogEntry) => ReactNode;
  listLabel: string;
}) {
  const t = useTranslations("context");
  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);
  const [visible, setVisible] = useState(pageSize);
  const matching = catalog.data?.documents.filter(({ path }) => path.toLowerCase().includes(deferredFilter.trim().toLowerCase()));

  return (
    <div className={styles.stack}>
      <div className={styles.actions}>
        {catalog.data && <span className={styles.muted}>{t("published", { revision: catalog.data.revision })}</span>}
        <Button size="sm" kind="secondary" onClick={() => void catalog.refetch()} disabled={catalog.isFetching}>
          {t("refresh")}
        </Button>
      </div>
      <input
        className={styles.input}
        type="search"
        aria-label={t("filter")}
        placeholder={t("filter")}
        value={filter}
        onChange={(event) => { setFilter(event.target.value); setVisible(pageSize); }}
      />
      {catalog.isPending && <p role="status">{t("loading")}</p>}
      {catalog.isError && <p role="alert">{t("loadError")} {catalog.error.message}</p>}
      {catalog.data?.capped && <p className={styles.notice}>{t("cap")}</p>}
      {catalog.data?.documents.length === 0 && <p>{t("empty")}</p>}
      {catalog.data && catalog.data.documents.length > 0 && matching?.length === 0 && <p>{t("noMatch")}</p>}
      {matching && matching.length > 0 && (
        <ul className={`${styles.rows} ${styles.catalogRows}`} aria-label={listLabel} aria-busy={filter !== deferredFilter}>
          {matching.slice(0, visible).map((entry) => <li key={entry.path} className={styles.row}>{renderDocument(entry)}</li>)}
        </ul>
      )}
      {matching && matching.length > visible && (
        <Button size="sm" kind="secondary" onClick={() => setVisible((size) => size + pageSize)}>{t("showMore")}</Button>
      )}
    </div>
  );
}

export function DocumentType({ type }: { type: string }) {
  return <Badge color="var(--text-secondary)">{type}</Badge>;
}

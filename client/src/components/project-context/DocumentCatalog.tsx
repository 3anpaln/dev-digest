"use client";

import { useDeferredValue, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Badge, Button } from "@devdigest/ui";
import type { ProjectContextCatalog } from "@devdigest/shared";
import type { useProjectContextCatalog } from "@/lib/hooks/project-context";
import styles from "./project-context.module.css";

const pageSize = 100;
type CatalogEntry = ProjectContextCatalog["documents"][number];

export function DocumentCatalog({ catalog, renderDocument, listLabel, libraryRefresh }: {
  catalog: ReturnType<typeof useProjectContextCatalog>;
  renderDocument: (document: CatalogEntry) => ReactNode;
  listLabel: string;
  libraryRefresh?: { run: () => void; pending: boolean; error: Error | null };
}) {
  const t = useTranslations("context");
  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);
  const [visible, setVisible] = useState(pageSize);
  const matching = catalog.data?.documents.filter(({ path }) => path.toLowerCase().includes(deferredFilter.trim().toLowerCase()));
  let remaining = visible;
  const groups = new Map<string, CatalogEntry[]>();
  if (libraryRefresh && matching) {
    for (const entry of matching) {
      const group = groups.get(entry.type);
      if (group) group.push(entry);
      else groups.set(entry.type, [entry]);
    }
  }
  const renderRows = (entries: CatalogEntry[]) =>
    entries.map((entry) => <li key={entry.path} className={styles.row}>{renderDocument(entry)}</li>);

  return (
    <div className={styles.stack}>
      <div className={styles.actions}>
        {catalog.data && <span className={styles.muted}>{t("published", { revision: catalog.data.revision })}</span>}
        <Button size="sm" kind="secondary" onClick={libraryRefresh?.run ?? (() => void catalog.refetch())}
          disabled={catalog.isFetching || libraryRefresh?.pending}>
          {t(libraryRefresh?.pending ? "refreshing" : "refresh")}
        </Button>
      </div>
      {libraryRefresh?.error && <p role="alert">{t("refreshError")} {libraryRefresh.error.message}</p>}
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
      {groups.size > 0 ? (
        <div role="region" className={styles.catalogRows} aria-label={t("serializesAs")} aria-busy={filter !== deferredFilter}>
          <h2 className={styles.catalogLabel}>{t("serializesAs")}</h2>
          {Array.from(groups, ([type, entries]) => {
            if (remaining === 0) return null;
            const rows = entries.slice(0, remaining);
            remaining -= rows.length;
            return (
              <div className={styles.catalogGroup} key={type}>
                <h3>{type}</h3>
                <ul className={styles.rows} aria-label={type}>{renderRows(rows)}</ul>
              </div>
            );
          })}
        </div>
      ) : matching && matching.length > 0 && (
        <ul className={`${styles.rows} ${styles.catalogRows}`} aria-label={listLabel} aria-busy={filter !== deferredFilter}>
          {renderRows(matching.slice(0, visible))}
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

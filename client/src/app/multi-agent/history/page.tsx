"use client";

import Link from "next/link";
import { useFormatter } from "next-intl";
import { Button, EmptyState, Icon } from "@devdigest/ui";
import { AppShell } from "@/components/app-shell";
import { useGroupedReviewHistory } from "@/lib/hooks/grouped-review";
import styles from "../review.module.css";

export default function MultiAgentHistoryPage() {
  const query = useGroupedReviewHistory();
  const format = useFormatter();
  const runs = query.data?.pages.flatMap((page) => page.runs) ?? [];

  return <AppShell crumb={[{ label: "Multi-Agent Review", href: "/multi-agent" }, { label: "Run history" }]}>
    <section className={`${styles.page} ${styles.history}`}>
      <header className={styles.resultsHeader}>
        <div className={styles.intro}><h1>Multi-Agent Run History</h1></div>
        <Link href="/multi-agent" className={styles.actionLink}><Icon.Settings size={14} aria-hidden />Configure run</Link>
      </header>
      {query.isPending && <p role="status">Loading review runs…</p>}
      {query.isError && !query.isFetchNextPageError && (
        <p role="alert">Could not load run history. <Button size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>Retry</Button></p>
      )}
      {query.isSuccess && !runs.length && <EmptyState icon="History" title="No multi-agent runs yet" />}
      {runs.length > 0 && (
        <ul className={styles.historyList}>
          {runs.map((run) => (
            <li key={run.id}>
              <Link className={styles.historyLink} href={`/multi-agent/${run.id}`}>
                <span>
                  <strong>#{run.pr_number} · {run.pr_title}</strong>
                  <span className={styles.muted}>{run.repo_full_name}</span>
                </span>
                <time className={styles.muted} dateTime={run.ran_at}>
                  {format.dateTime(new Date(run.ran_at), { dateStyle: "medium", timeStyle: "medium" })}
                </time>
                <Icon.ChevronRight size={16} aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {query.isFetchNextPageError && <p role="alert">Could not load older runs. Try again.</p>}
      {query.hasNextPage && (
        <div>
          <Button kind="secondary" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
            {query.isFetchingNextPage ? "Loading older runs…" : "Load older runs"}
          </Button>
        </div>
      )}
    </section>
  </AppShell>;
}

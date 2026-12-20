"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, EmptyState, Icon } from "@devdigest/ui";
import { AppShell } from "@/components/app-shell";
import { AgentPicker } from "@/components/reviews/AgentPicker";
import { usePulls, useRepos } from "@/lib/hooks/core";
import styles from "./review.module.css";

export default function ConfigureReviewPage() {
  const router = useRouter();
  const repos = useRepos();
  const [repoId, setRepoId] = useState("");
  const [prId, setPrId] = useState("");
  const [launching, setLaunching] = useState(false);
  const repo = repos.data?.find(({ id }) => id === repoId);
  const pulls = usePulls(repo?.id);
  const available = pulls.data
    ?.filter(({ id }) => id)
    .sort((a, b) => b.number - a.number) ?? [];
  const pull = available.find(({ id }) => id === prId);

  return <AppShell crumb={[{ label: "Multi-Agent Review" }, { label: "Configure run" }]}>
    <section className={styles.configure}>
      <header className={styles.controls}>
        <div className={styles.intro}>
          <h1>Run a Multi-Agent Review</h1>
          <p>Choose a pull request and the agents you want to run in parallel.</p>
        </div>
        <Link href="/multi-agent/history" className={styles.actionLink}><Icon.History size={14} aria-hidden />Run history</Link>
      </header>
      <div className={styles.scope}>
        <label className={styles.field}>Repository
          <span className={styles.select}>
            <select value={repo?.id ?? ""} disabled={launching || !repos.data?.length}
              onChange={(event) => { setRepoId(event.target.value); setPrId(""); }}>
              <option value="">Choose a repository</option>
              {repos.data?.map(({ id, full_name }) => <option key={id} value={id}>{full_name}</option>)}
            </select>
            <Icon.ChevronDown size={14} aria-hidden />
          </span>
        </label>
        {repos.isPending && <p role="status">Loading repositories…</p>}
        {repos.isError && <p role="alert">Could not load repositories. <Button size="sm" onClick={() => void repos.refetch()}>Retry</Button></p>}
        {repos.data?.length === 0 && <p>No repositories are available.</p>}
        <label className={styles.field}>Pull request
          <span className={styles.select}>
            <select value={pull?.id ?? ""} disabled={launching || !available.length} onChange={(event) => setPrId(event.target.value)}>
              <option value="">Choose a pull request</option>
              {available.map(({ id, number, title }) => <option key={id} value={id!}>#{number} · {title}</option>)}
            </select>
            <Icon.ChevronDown size={14} aria-hidden />
          </span>
        </label>
        {repo && pulls.isPending && <p role="status">Loading pull requests…</p>}
        {repo && pulls.isError && <p role="alert">Could not load pull requests. <Button size="sm" onClick={() => void pulls.refetch()}>Retry</Button></p>}
        {repo && pulls.isSuccess && !available.length && <p>No pull requests are available.</p>}
      </div>
      {pull?.id ? <AgentPicker key={pull.id} prId={pull.id} onStart={() => setLaunching(true)}
          onSettled={() => setLaunching(false)} onStarted={({ multi_agent_run_id }) => {
            if (multi_agent_run_id) router.push(`/multi-agent/${multi_agent_run_id}`);
          }} /> : <div className={styles.empty}>
        <EmptyState icon="GitPullRequest" title="Pick a pull request first" />
      </div>}
    </section>
  </AppShell>;
}

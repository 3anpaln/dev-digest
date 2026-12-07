"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button, Icon } from "@devdigest/ui";
import type { OnboardingLink, OnboardingTour } from "@devdigest/shared";
import { MermaidDiagram } from "@/components/mermaid-diagram/MermaidDiagram";
import { githubBlobUrl } from "@/lib/github-urls";
import styles from "./tour.module.css";

const SECTIONS = ["architecture", "critical_paths", "setup", "reading_path", "first_tasks"] as const;
type Section = typeof SECTIONS[number];
const anchorFor = (section: Section) => `tour-${section.replaceAll("_", "-")}`;
const SECTION_ICONS = {
  architecture: Icon.Layers, critical_paths: Icon.Activity, setup: Icon.Command,
  reading_path: Icon.ListChecks, first_tasks: Icon.Target,
} satisfies Record<Section, typeof Icon.Layers>;

const SAFE_DIAGRAM = /^flowchart LR(?:\n  f\d+\["[\w./ @+-]+"\] --> f\d+\["[\w./ @+-]+"\]){1,16}$/;

function reveal(id: string) {
  if (!SECTIONS.some((section) => anchorFor(section) === id)) return;
  const details = document.getElementById(id);
  if (!(details instanceof HTMLDetailsElement)) return;
  details.open = true;
  return details;
}

export function TourSections({ tour, repoName }: { tour: OnboardingTour; repoName?: string }) {
  const t = useTranslations("onboardingTour");
  const { sections, notices, revision } = tour;

  useEffect(() => {
    const syncHash = () => reveal(window.location.hash.slice(1))?.scrollIntoView({ block: "start" });
    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);

  const fileLink = (file: OnboardingLink) => <SourceLink file={file} revision={revision} repoName={repoName} />;
  const sourceList = (files: OnboardingLink[], showOpen = false) => (
    <ul className={styles.sources}>
      {files.map((file) => <li key={file.path}>
        <SourceLink file={file} revision={revision} repoName={repoName} showOpen={showOpen} />
      </li>)}
    </ul>
  );
  const content: Record<Section, ReactNode> = {
    architecture: <>
      {sections.architecture.overview && <p>{sections.architecture.overview}</p>}
      {sections.architecture.diagram && SAFE_DIAGRAM.test(sections.architecture.diagram) &&
        <MermaidDiagram chart={sections.architecture.diagram} />}
      {!sections.architecture.overview && !notices.architecture && <p>{t("noSection")}</p>}
    </>,
    critical_paths: sections.critical_paths.length ? (
      <ul className={styles.entries}>
        {sections.critical_paths.map(({ title, description, files }, index) => (
          <li key={`${title}-${index}`}><h3>{title}</h3><p>{description}</p>{sourceList(files, true)}</li>
        ))}
      </ul>
    ) : null,
    setup: sections.setup.length ? (
      <ol className={styles.steps}>
        {sections.setup.map(({ command, description, source }, index) => (
          <li key={`${source.path}-${index}`}>
            <p>{description}</p>
            <Command command={command} />
            {fileLink(source)}
          </li>
        ))}
      </ol>
    ) : null,
    reading_path: sections.reading_path.length ? (
      <ol className={styles.steps}>
        {sections.reading_path.map((file) => (
          <li key={file.path}>{fileLink(file)}<p>{file.description}</p></li>
        ))}
      </ol>
    ) : null,
    first_tasks: sections.first_tasks.length ? (
      <ul className={styles.entries}>
        {sections.first_tasks.map(({ title, description, completion, files }, index) => (
          <li key={`${title}-${index}`}>
            <h3>{t("suggestion")} · {title}</h3><p>{description}</p>
            {completion && <p><strong>{t("completion")}</strong> {completion}</p>}
            {sourceList(files)}
          </li>
        ))}
      </ul>
    ) : null,
  };

  return (
    <div className={styles.layout}>
      <nav aria-label={t("contents")} className={styles.contents}>
        <h2>{t("contents")}</h2>
        <ul>{SECTIONS.map((section) => (
          <li key={section}>
            <a href={`#${anchorFor(section)}`} onClick={(event) => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              const details = reveal(anchorFor(section));
              if (!details) return;
              event.preventDefault();
              const hash = event.currentTarget.hash;
              if (window.location.hash !== hash) window.history.pushState(null, "", hash);
              details.scrollIntoView({ block: "start" });
              details.querySelector("summary")?.focus({ preventScroll: true });
            }}>{t(section)}</a>
          </li>
        ))}</ul>
      </nav>
      <div className={styles.sections}>
        {SECTIONS.map((section) => {
          const SectionIcon = SECTION_ICONS[section];
          return (
          <details key={section} id={anchorFor(section)} className={styles.section} open>
            <summary>
              <span className={styles.sectionIcon}><SectionIcon size={17} aria-hidden="true" /></span>
              <h2>{t(section)}</h2>
              <Icon.ChevronDown className={styles.chevron} size={17} aria-hidden="true" />
            </summary>
            <div className={styles.body}>
              {content[section]}
              {(notices[section] || content[section] === null) && <p className={styles.sectionNotice}>{notices[section] ?? t("noSection")}</p>}
            </div>
          </details>
          );
        })}
      </div>
    </div>
  );
}

function SourceLink({ file, repoName, revision, showOpen }: {
  file: OnboardingLink; repoName?: string; revision: string; showOpen?: boolean;
}) {
  const t = useTranslations("onboardingTour");
  if (!repoName || !/^[\w.-]+\/[\w.-]+$/.test(repoName) ||
      !file.path.split("/").every((part) => part && part !== "." && part !== ".." && !/[\\\u0000-\u001f]/.test(part))) {
    return <code>{file.path}</code>;
  }
  return (
    <a href={githubBlobUrl(repoName, revision, file.path)} aria-label={t("openFile", { path: file.path })}
      target="_blank" rel="noopener noreferrer" className={styles.source}>
      <code>{file.path}</code>{showOpen && <span>{t("open")}</span>}<Icon.ExternalLink size={13} aria-hidden="true" />
    </a>
  );
}

function Command({ command }: { command: string }) {
  const t = useTranslations("onboardingTour");
  const [feedback, setFeedback] = useState<"commandSuccess" | "commandFailure">();

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setFeedback("commandSuccess");
    } catch {
      setFeedback("commandFailure");
    }
  }

  return (
    <>
      <div className={styles.command}>
        <pre><code>{command}</code></pre>
        <Button type="button" icon="Copy" size="sm" kind="ghost" onClick={copy}>{t("copyCommand")}</Button>
      </div>
      {feedback && <small role="status" className={styles.feedback}>{t(feedback)}</small>}
    </>
  );
}

"use client";

import { useEffect, useId } from "react";
import { useTranslations } from "next-intl";
import { Button, Icon } from "@devdigest/ui";
import type { BriefFocus, BriefRevision, PrBrief } from "@devdigest/shared";
import { usePrBrief } from "@/lib/hooks/brief";
import { githubBlobUrl } from "@/lib/github-urls";
import { ApiError } from "@/lib/api";
import { BlastRadiusCard, BlastRadiusView } from "./BlastRadiusCard";
import s from "./brief.module.css";

interface Props {
  prId: string;
  repoId: string;
  repoFullName: string | null;
  revision: BriefRevision;
  detailConfirmed: boolean;
  filesCurrent?: boolean;
  onFocus: (focus: BriefFocus) => void;
}

function matches(revision: BriefRevision, entry: BriefRevision) {
  return !!revision.base_sha && revision.base_sha === entry.base_sha && revision.head_sha === entry.head_sha;
}

export function PrBriefCard({ prId, repoId, repoFullName, revision, detailConfirmed, filesCurrent = true, onFocus }: Props) {
  const t = useTranslations("brief");
  const title = useId();
  const { read, generate } = usePrBrief(prId);
  const { data, refetch } = read;
  const brief = data?.brief;
  const pending = generate.isPending || data?.generation.status === "pending";
  const outdated = !!brief && (!matches(revision, brief) || (data && !matches(data.revision, brief)));
  const detailMatches = detailConfirmed && !!data && matches(revision, data.revision);
  const canOpenFocus = !!brief && detailMatches && filesCurrent && !outdated && !read.isError;
  const failure = data?.generation.status === "failed" ? data.generation.error : undefined;
  const rejected = generate.error instanceof ApiError ? generate.error.code : undefined;

  useEffect(() => {
    if (detailConfirmed) void refetch({ cancelRefetch: false });
  }, [detailConfirmed, revision.base_sha, revision.head_sha, refetch]);

  return (
    <section className={s.card} aria-labelledby={title}>
      <header className={s.header}>
        <h2 id={title}><Icon.FileText size={18} aria-hidden="true" />{t("title")}</h2>
        {data && (
          <Button type="button" size="sm" kind="secondary" icon={brief ? "RefreshCw" : undefined}
            disabled={pending || read.isError}
            onClick={() => generate.mutate()}>
            {brief ? t("refresh") : t("generate")}
          </Button>
        )}
      </header>

      <div role="status" aria-live="polite" className={s.status}>
        {outdated && <p>{t("outdated")}</p>}
        {pending ? t(brief ? "refreshing" : "generating") :
          read.isLoading ? t("loading") :
          !outdated && (
            brief && !detailMatches ? t("checkingRevision") :
            brief?.review_focus.length && !filesCurrent ? t("unverifiedDiff") : ""
          )}
      </div>
      {read.isError && (
        <p role="alert" className={s.notice}>
          {t("readError")} <button type="button" className={s.textButton} onClick={() => void refetch()}>{t("retryRead")}</button>
        </p>
      )}
      {!pending && (generate.isError || failure) && (
        <p role="alert" className={s.notice}>
          {t(`errors.${rejected === "brief_revision_unavailable" ? "revision_unavailable" :
            rejected === "brief_revision_busy" ? "revision_busy" : failure ?? "generation_failed"}`)}
        </p>
      )}
      {brief ? (
        <BriefContent brief={brief} repoFullName={repoFullName} canOpenFocus={canOpenFocus} onFocus={onFocus} />
      ) : data && (
        <>
          {!pending && <p className={s.muted}>{t("unavailable")}</p>}
          <BlastRadiusCard prId={prId} repoId={repoId} repoFullName={repoFullName}
            revision={`${revision.base_sha}:${revision.head_sha}`} />
        </>
      )}
    </section>
  );
}

function BriefContent({ brief, repoFullName, canOpenFocus, onFocus }: {
  brief: PrBrief;
  repoFullName: string | null;
  canOpenFocus: boolean;
  onFocus: Props["onFocus"];
}) {
  const t = useTranslations("brief");
  const targets = new Map(brief.risk_targets.map(({ file, ...target }) => [file, target]));
  const partial = Object.values(brief.evidence).includes("partial");
  return (
    <>
      <p className={s.summary}>{brief.summary}</p>
      {partial && <p className={s.notice}>{t("partial")}</p>}
      <section className={s.block}>
        <h3>{t("block.risks")}</h3>
        {brief.risks.risks.length ? (
          <ul className={s.entries}>
            {brief.risks.risks.map((risk, index) => (
              <li key={`${risk.title}:${index}`}>
                <strong>{risk.title}</strong>
                <ul className={s.references}>
                  {risk.file_refs.map((file) => {
                    const target = targets.get(file);
                    return (
                      <li key={file}>{target ? (
                        <a href={githubBlobUrl(`${target.owner}/${target.repo}`, target.revision, file)}
                          target="_blank" rel="noopener noreferrer"><code>{file}</code></a>
                      ) : <code>{file}</code>}</li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        ) : <p className={s.muted}>{t("noRisks")}</p>}
      </section>
      <section className={s.block}>
        <h3>{t("block.focus")}</h3>
        {brief.review_focus.length ? (
          <ol className={s.focusList}>
            {brief.review_focus.map((focus, index) => {
              const label = <code>{focus.file}:{focus.line}</code>;
              return (
                <li key={`${focus.file}:${focus.line}:${index}`}>
                  {canOpenFocus ? (
                    <button type="button" className={s.textButton} onClick={() => onFocus(focus)}>{label}</button>
                  ) : <span>{label}</span>}
                  <p>{focus.reason}</p>
                </li>
              );
            })}
          </ol>
        ) : <p className={s.muted}>{t("noFocus")}</p>}
      </section>
      <section className={s.block}>
        <h3>{t("block.intent")}</h3>
        {brief.intent ? (
          <>
            <p>{brief.intent.summary}</p>
            {(["in_scope", "out_of_scope"] as const).map((scope) => !!brief.intent?.[scope].length && (
              <div key={scope}>
                <h4>{t(scope)}</h4>
                <ul>{[...new Set(brief.intent[scope])].map((item) => <li key={item}>{item}</li>)}</ul>
              </div>
            ))}
          </>
        ) : <p className={s.muted}>{t("missingIntent")}</p>}
      </section>
      {brief.blast ? <BlastRadiusView title={t("block.blast")} data={brief.blast} repoFullName={repoFullName} /> : (
        <section className={s.block}>
          <h3>{t("block.blast")}</h3>
          <p className={s.muted}>{t("missingBlast")}</p>
        </section>
      )}
      {!!brief.attribution.length && (
        <section className={s.block}>
          <h3>{t("block.attachments")}</h3>
          <dl className={s.attribution}>
            {brief.attribution.map(({ type, agents }) => (
              <div key={type}><dt>{type}</dt><dd>{agents.map(({ name }) => name).join(", ")}</dd></div>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}

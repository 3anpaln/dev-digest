"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { SectionLabel, Button, Icon } from "@devdigest/ui";
import { DiffViewer, type DiffCommentApi } from "@/components/diff-viewer";
import { useSmartDiff } from "@/lib/hooks/core";
import { usePrComments, useCreatePrComment, useFindingAction } from "@/lib/hooks/reviews";
import { notify } from "@/lib/toast";
import type { FindingRecord, PrFile, SmartDiffRole } from "@devdigest/shared";
import { FindingCard } from "../FindingCard/FindingCard";
import styles from "./styles.module.css";

interface DiffTabProps {
  prId: string | null;
  filesCount: number;
  files: PrFile[];
  findings: FindingRecord[];
  revision: string;
  /** Inline commenting is offered only on open PRs (GitHub rejects otherwise). */
  canComment?: boolean;
}

const orderModes = ["smartOrder", "originalOrder"] as const;

function DiffGroup({ role, filesCount, findingsCount, children }: {
  role: SmartDiffRole;
  filesCount: number;
  findingsCount: number;
  children: React.ReactNode;
}) {
  const t = useTranslations("prReview.smartDiff");
  const [open, setOpen] = React.useState(false);

  return (
    <div className={styles.group}>
      <button type="button" className={styles.groupHeader} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <Icon.ChevronRight className={styles.chevron} size={14} aria-hidden />
        <span className={styles.roleMarker} data-role={role} aria-hidden />
        <span className={styles.roleLabel}>{t(`${role}Label`)}</span>
        {findingsCount > 0 && <span className={styles.findingCount}>{t("filesWithFindings", { count: findingsCount })}</span>}
        <span className={styles.fileCount}>{t("filesCount", { count: filesCount })}</span>
      </button>
      {open && children}
    </div>
  );
}

export function DiffTab({ prId, filesCount, files, findings, revision, canComment }: DiffTabProps) {
  const t = useTranslations("prReview.smartDiff");
  const { data: comments } = usePrComments(prId);
  const create = useCreatePrComment(prId);
  const findingAction = useFindingAction();
  const [order, setOrder] = React.useState<(typeof orderModes)[number]>("smartOrder");
  const wantsSmartOrder = order === "smartOrder" && files.length > 0;
  const smartDiff = useSmartDiff(wantsSmartOrder ? prId : null, revision);
  // Comments start hidden so the diff is clean by default — toggle to reveal.
  const [showComments, setShowComments] = React.useState(false);

  const commentCount = comments?.length ?? 0;
  const findingsByFile = new Map<string, FindingRecord[]>();
  for (const finding of findings) {
    const fileFindings = findingsByFile.get(finding.file) ?? [];
    fileFindings.push(finding);
    findingsByFile.set(finding.file, fileFindings);
  }

  // The detail response owns patches and GitHub order. Use the role map only
  // when it covers the displayed revision's files.
  const roleByPath = new Map(smartDiff.data?.groups.flatMap((group) =>
    group.files.map((file) => [file.path, group.role] as const),
  ));
  const groups = new Map<SmartDiffRole, PrFile[]>(smartDiff.data?.groups.map(({ role }) => [role, []]));
  for (const file of files) {
    const role = roleByPath.get(file.path);
    if (role) groups.get(role)?.push(file);
  }
  const grouped = wantsSmartOrder && !!smartDiff.data && roleByPath.size === files.length &&
    files.every((file) => roleByPath.has(file.path));
  const groupError = !!prId && wantsSmartOrder && !grouped && !smartDiff.isFetching;

  const commenting: DiffCommentApi = {
    comments: comments ?? [],
    canComment: !!canComment && !!prId,
    showComments,
    posting: create.isPending,
    onSubmit: async (input) => {
      try {
        const res = await create.mutateAsync(input);
        setShowComments(true); // a just-posted comment shouldn't stay hidden
        return res;
      } catch (err) {
        notify.error(err instanceof Error ? err.message : "Couldn't post the comment to GitHub.");
        throw err;
      }
    },
  };

  const renderFinding = (finding: FindingRecord) => (
    <FindingCard
      key={finding.id}
      f={finding}
      defaultExpanded
      inline
      pending={findingAction.isPending}
      onAction={(action) => {
        if (!prId) return;
        findingAction.mutate({ prId, findingId: finding.id, action }, {
          onError: (error) => notify.error(error.message),
        });
      }}
    />
  );
  const viewerProps = { commenting, findingsByFile, renderFinding };

  return (
    <section>
      <SectionLabel
        icon="Code"
        right={
          commentCount > 0 ? (
            <Button
              kind="ghost"
              size="sm"
              icon={showComments ? "EyeOff" : "Eye"}
              onClick={() => setShowComments((v) => !v)}
            >
              {showComments ? "Hide comments" : "Show comments"} ({commentCount})
            </Button>
          ) : undefined
        }
      >
        {grouped ? t("groupedByRole") : t("filesChanged")}
      </SectionLabel>
      <div className={styles.toolbar}>
        <span>{t("filesCount", { count: filesCount })}</span>
        {files.length > 0 && prId && (
          <div role="group" aria-label={t("orderLabel")} className={styles.order}>
            {orderModes.map((mode) => (
              <button type="button" key={mode} aria-pressed={order === mode} onClick={() => setOrder(mode)}>
                {t(mode)}
              </button>
            ))}
          </div>
        )}
      </div>
      {wantsSmartOrder && !grouped && smartDiff.isFetching && <p role="status" className={styles.notice}>{t("loading")}</p>}
      {groupError && (
        <div className={styles.notice}>
          <span role="status">{t("unavailable")}</span>
          <Button kind="ghost" size="sm" onClick={() => smartDiff.refetch()}>{t("retry")}</Button>
        </div>
      )}
      {grouped ? (
        <div className={styles.groups}>
          {[...groups].filter(([, groupFiles]) => groupFiles.length > 0).map(([role, groupFiles]) => (
            <DiffGroup
              key={role}
              role={role}
              filesCount={groupFiles.length}
              findingsCount={groupFiles.filter((file) => findingsByFile.has(file.path)).length}
            >
              <DiffViewer files={groupFiles} {...viewerProps} />
            </DiffGroup>
          ))}
        </div>
      ) : (
        <DiffViewer files={files} {...viewerProps} />
      )}
    </section>
  );
}

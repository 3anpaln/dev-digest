"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { SectionLabel, Button, Icon, SeverityBadge } from "@devdigest/ui";
import { DiffViewer, type DiffCommentApi } from "@/components/diff-viewer";
import { useSmartDiff } from "@/lib/hooks/core";
import { SEVERITY_ORDER } from "@/lib/finding-severity";
import { usePrComments, useCreatePrComment, useFindingAction } from "@/lib/hooks/reviews";
import { notify } from "@/lib/toast";
import type { BriefFocus, FindingRecord, PrFile, Severity, SmartDiffRole } from "@devdigest/shared";
import { FindingCard } from "../FindingCard/FindingCard";
import styles from "./styles.module.css";

interface DiffTabProps {
  prId: string | null;
  filesCount: number;
  files: PrFile[];
  findings: FindingRecord[];
  evalReviewIds?: ReadonlySet<string>;
  revision: string;
  /** Inline commenting is offered only on open PRs (GitHub rejects otherwise). */
  canComment?: boolean;
  order?: (typeof orderModes)[number];
  onOrderChange?: (mode: (typeof orderModes)[number]) => void;
  target?: BriefFocus;
  missingTarget?: boolean;
}

const orderModes = ["smartOrder", "originalOrder"] as const;
function FileSection({ label, count, open, onToggle, severityCounts, children }: {
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  severityCounts?: ReadonlyMap<Severity, number>;
  children: React.ReactNode;
}) {
  const t = useTranslations("prReview.smartDiff");
  return (
    <div className={styles.fileSection}>
      <button type="button" className={`${styles.groupHeader} ${styles.fileSectionHeader}`} aria-expanded={open} onClick={onToggle}>
        <Icon.ChevronRight className={styles.chevron} size={14} aria-hidden />
        <span className={`${styles.roleLabel} ${styles.fileSectionLabel}`}>{label}</span>
        <span className={styles.fileCount}>{t("filesCount", { count })}</span>
        {severityCounts && (
          <span className={styles.severityCounts}>
            {[...severityCounts].sort(([a], [b]) => (SEVERITY_ORDER[a] ?? 9) - (SEVERITY_ORDER[b] ?? 9)).map(([severity, total]) => {
              const label = t(`${severity}Count`, { count: total });
              return (
                <span key={severity} role="img" aria-label={label} title={label}>
                  <SeverityBadge severity={severity} count={total} compact />
                </span>
              );
            })}
          </span>
        )}
      </button>
      {open && children}
    </div>
  );
}

function DiffGroup({ role, files, findingsByFile, getSeverityRank, viewerProps, open, onToggle, target }: {
  role: SmartDiffRole;
  files: PrFile[];
  findingsByFile: ReadonlyMap<string, FindingRecord[]>;
  getSeverityRank: (file: PrFile) => number;
  viewerProps: Pick<React.ComponentProps<typeof DiffViewer>, "commenting" | "renderFinding">;
  open: boolean;
  onToggle: () => void;
  target?: BriefFocus;
}) {
  const t = useTranslations("prReview.smartDiff");
  const [findingsOpen, setFindingsOpen] = React.useState(true);
  const [otherFilesOverride, setOtherFilesOpen] = React.useState<boolean>();
  const filesWithFindings: PrFile[] = [];
  const otherFiles: PrFile[] = [];
  const severityCounts = new Map<Severity, number>();

  for (const file of files) {
    const findings = findingsByFile.get(file.path);
    if (!findings?.length) {
      otherFiles.push(file);
      continue;
    }
    filesWithFindings.push(file);
    for (const { severity } of findings) {
      severityCounts.set(severity, (severityCounts.get(severity) ?? 0) + 1);
    }
  }
  filesWithFindings.sort((a, b) => getSeverityRank(a) - getSeverityRank(b));
  const otherFilesOpen = otherFilesOverride ?? otherFiles.some(({ path }) => path === target?.file);
  const blockersOnly = role === "docs" || role === "boilerplate";
  const getDefaultFileOpen = (file: PrFile) => {
    if (getSeverityRank(file) === SEVERITY_ORDER.CRITICAL) return true;
    return blockersOnly ? false : undefined;
  };
  const groupLabel = t(`${role}Label`);
  const diffProps = { ...viewerProps, findingsByFile, getDefaultFileOpen, target };

  return (
    <div role="group" aria-label={groupLabel} className={styles.group}>
      <button type="button" className={styles.groupHeader} aria-expanded={open} onClick={onToggle}>
        <Icon.ChevronRight className={styles.chevron} size={14} aria-hidden />
        <span className={styles.roleMarker} data-role={role} aria-hidden />
        <span className={styles.roleLabel}>{groupLabel}</span>
        {filesWithFindings.length > 0 && <span className={styles.findingCount}>{t("filesWithFindings", { count: filesWithFindings.length })}</span>}
        <span className={styles.fileCount}>{t("filesCount", { count: files.length })}</span>
      </button>
      {open && (filesWithFindings.length > 0 ? (
        <div className={styles.fileSections}>
          <FileSection label={t("findingsSection")} count={filesWithFindings.length} open={findingsOpen} onToggle={() => setFindingsOpen((value) => !value)} severityCounts={severityCounts}>
            <DiffViewer files={filesWithFindings} {...diffProps} />
          </FileSection>
          {otherFiles.length > 0 && (
            <FileSection label={t("otherFilesSection")} count={otherFiles.length} open={otherFilesOpen} onToggle={() => setOtherFilesOpen(!otherFilesOpen)}>
              <DiffViewer files={otherFiles} {...diffProps} />
            </FileSection>
          )}
        </div>
      ) : <DiffViewer files={files} {...diffProps} />)}
    </div>
  );
}

export function DiffTab({ prId, filesCount, files, findings, revision, canComment, order: controlledOrder, onOrderChange, target, missingTarget, evalReviewIds }: DiffTabProps) {
  const t = useTranslations("prReview.smartDiff");
  const brief = useTranslations("brief");
  const { data: comments } = usePrComments(prId);
  const create = useCreatePrComment(prId);
  const findingAction = useFindingAction();
  const [localOrder, setLocalOrder] = React.useState<(typeof orderModes)[number]>("smartOrder");
  const order = controlledOrder ?? localOrder;
  const setOrder = onOrderChange ?? setLocalOrder;
  const [groupOpenOverrides, setGroupOpenOverrides] = React.useState<Partial<Record<SmartDiffRole, boolean>>>({});
  const wantsSmartOrder = order === "smartOrder" && files.length > 0;
  const smartDiff = useSmartDiff(wantsSmartOrder ? prId : null, revision);
  // Comments start hidden so the diff is clean by default — toggle to reveal.
  const [showComments, setShowComments] = React.useState(false);

  const commentCount = comments?.length ?? 0;
  const findingsByFile = new Map<string, FindingRecord[]>();
  const severityRankByFile = new Map<string, number>();
  for (const finding of findings) {
    const fileFindings = findingsByFile.get(finding.file) ?? [];
    fileFindings.push(finding);
    findingsByFile.set(finding.file, fileFindings);
    const rank = SEVERITY_ORDER[finding.severity] ?? 9;
    severityRankByFile.set(finding.file, Math.min(rank, severityRankByFile.get(finding.file) ?? rank));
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
      evalEligible={evalReviewIds?.has(finding.review_id)}
      pending={findingAction.isPending}
      onAction={(action) => {
        if (!prId) return;
        findingAction.mutate({ prId, findingId: finding.id, action }, {
          onError: (error) => notify.error(error.message),
        });
      }}
    />
  );
  const viewerProps = { commenting, renderFinding };
  const getSeverityRank = (file: PrFile) => severityRankByFile.get(file.path) ?? 9;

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
      {(missingTarget || (target && !files.some(({ path }) => path === target.file))) &&
        <p role="status" className={styles.notice}>{brief("fileMissing")}</p>}
      {groupError && (
        <div className={styles.notice}>
          <span role="status">{t("unavailable")}</span>
          <Button kind="ghost" size="sm" onClick={() => smartDiff.refetch()}>{t("retry")}</Button>
        </div>
      )}
      {grouped ? (
        <div className={styles.groups}>
          {[...groups].filter(([, groupFiles]) => groupFiles.length > 0).map(([role, groupFiles]) => {
            const open = groupOpenOverrides[role] ??
              groupFiles.some((file) => file.path === target?.file || findingsByFile.has(file.path));

            return (
              <DiffGroup
                key={role}
                role={role}
                files={groupFiles}
                findingsByFile={findingsByFile}
                getSeverityRank={getSeverityRank}
                viewerProps={viewerProps}
                open={open}
                onToggle={() => setGroupOpenOverrides((previous) => ({ ...previous, [role]: !open }))}
                target={target}
              />
            );
          })}
        </div>
      ) : (
        <DiffViewer files={files} findingsByFile={findingsByFile}
          target={wantsSmartOrder && smartDiff.isFetching ? undefined : target} {...viewerProps} />
      )}
    </section>
  );
}

/* FileCard — one collapsible file in the diff: header (path, +/- stat, comment
   count) and, when open, its parsed lines plus any outdated comments. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Icon } from "@devdigest/ui";
import type { BriefFocus, FindingRecord } from "@devdigest/shared";
import type { PrFile } from "@/lib/types";
import { AUTO_EXPAND_MAX_LINES } from "../constants";
import { parsePatch, type Line } from "../helpers";
import {
  buildThreads,
  keysForLine,
  lineKey,
  partitionThreads,
  cs,
  type CommentThread,
  type DiffCommentApi,
} from "../comments";
import { s, chevronFor } from "../styles";
import { CodeLine } from "../CodeLine";
import { OutdatedComments } from "../OutdatedComments";

/** Threads anchored to a given parsed line (RIGHT=new, LEFT=old). */
function threadsForLine(ln: Line, matched: Map<string, CommentThread[]>): CommentThread[] {
  if (matched.size === 0) return [];
  const out: CommentThread[] = [];
  for (const key of keysForLine(ln)) {
    const list = matched.get(key);
    if (list) out.push(...list);
  }
  return out;
}

export function FileCard({ file, commenting, findings, renderFinding, defaultOpen, target }: {
  file: PrFile;
  commenting?: DiffCommentApi;
  findings?: FindingRecord[];
  renderFinding?: (finding: FindingRecord) => React.ReactNode;
  defaultOpen?: boolean;
  target?: BriefFocus;
}) {
  const t = useTranslations();
  const [openOverride, setOpenOverride] = React.useState<boolean>();
  const open = openOverride ?? (target ? true : defaultOpen) ?? ((file.additions ?? 0) + (file.deletions ?? 0) <= AUTO_EXPAND_MAX_LINES);
  const fileHeader = React.useRef<HTMLButtonElement>(null);
  const targetLine = React.useRef<HTMLDivElement>(null);
  const revealed = React.useRef<BriefFocus>(undefined);
  React.useEffect(() => {
    if (!target || !open || revealed.current === target) return;
    const element = targetLine.current ?? fileHeader.current;
    if (!element) return;
    revealed.current = target;
    element.focus({ preventScroll: true });
    element.scrollIntoView?.({ block: "center", inline: "nearest" });
  }, [open, target, file.patch]);
  const { lines, renderedKeys } = React.useMemo(() => {
    const lines = parsePatch(file.patch);
    return { lines, renderedKeys: new Set(lines.flatMap(keysForLine)) };
  }, [file.patch]);

  // Group this file's comments into threads, then split into ones we can anchor
  // to a rendered line vs. "outdated" (GitHub dropped the line / it's not here).
  const comments = commenting?.comments;
  const { matched, outdated } = React.useMemo(() => {
    if (!comments) return { matched: new Map<string, CommentThread[]>(), outdated: [] };
    const fileThreads = buildThreads(comments.filter((c) => c.path === file.path));
    return partitionThreads(fileThreads, renderedKeys);
  }, [comments, file.path, renderedKeys]);

  const findingsByLine = new Map<string, FindingRecord[]>();
  const unanchoredFindings: FindingRecord[] = [];
  for (const finding of findings ?? []) {
    const key = lineKey("RIGHT", finding.start_line);
    if (key && renderedKeys.has(key)) {
      const group = findingsByLine.get(key) ?? [];
      group.push(finding);
      findingsByLine.set(key, group);
    } else {
      unanchoredFindings.push(finding);
    }
  }

  const commentCount = commenting
    ? commenting.comments.filter((c) => c.path === file.path).length
    : 0;

  return (
    <div style={s.fileCard}>
      <button ref={fileHeader} type="button" aria-expanded={open} onClick={() => setOpenOverride(!open)} style={s.fileHeader}>
        <Icon.ChevronRight size={13} style={chevronFor(open)} aria-hidden />
        <Icon.FileText size={14} style={s.fileIcon} aria-hidden />
        <span style={s.fileIdentity}>
          <span className="mono" style={s.filePath} title={file.path}>{file.path}</span>
          {!!findings?.length && (
            <span role="img" aria-label={t("prReview.smartDiff.fileHasFindings")} title={t("prReview.smartDiff.fileHasFindings")} style={s.findingDot} />
          )}
        </span>
        <span className="mono tnum" style={s.fileStat}>
          <span style={s.addText}>+{file.additions}</span>{" "}
          <span style={s.delText}>−{file.deletions}</span>
        </span>
        {commentCount > 0 && (
          <span
            style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12, color: "var(--text-muted)" }}
          >
            <Icon.MessageSquare size={12} />
            {commentCount}
          </span>
        )}
      </button>
      {open && (
        <div style={s.fileBody}>
          {lines.length === 0 ? (
            <div style={s.noDiff}>{t("shell.diffViewer.noDiffText")}</div>
          ) : (
            lines.map((ln, i) => {
              const key = lineKey("RIGHT", ln.newNo);
              return (
                <CodeLine
                  key={i}
                  ln={ln}
                  path={file.path}
                  threads={threadsForLine(ln, matched)}
                  commenting={commenting}
                  findings={key ? findingsByLine.get(key) : undefined}
                  renderFinding={renderFinding}
                  focusRef={target && (target.side === "LEFT" ? ln.oldNo : ln.newNo) === target.line
                    ? targetLine : undefined}
                />
              );
            })
          )}
          {unanchoredFindings.length > 0 && renderFinding && (
            <div style={cs.outdatedWrap}>
              <div style={cs.outdatedTitle}>{t("prReview.smartDiff.findingsOutsidePatch")}</div>
              {unanchoredFindings.map(renderFinding)}
            </div>
          )}
          {commenting && commenting.showComments && <OutdatedComments threads={outdated} />}
        </div>
      )}
    </div>
  );
}

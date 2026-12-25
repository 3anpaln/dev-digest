/* FindingCard — ported from findings.jsx (createElement → TSX).
   Severity icon+label, category, file:line, confidence, markdown rationale +
   suggestion, accept/dismiss actions. Accept/dismiss reflect persisted
   timestamps. */
"use client";

import React from "react";
import { useTranslations } from "next-intl";
import {
  Icon,
  SeverityBadge,
  CategoryTag,
  MonoLink,
  ConfidenceNum,
  Button,
  Markdown,
  type Severity,
  type Category,
} from "@devdigest/ui";
import type { FindingRecord, FindingActionKind } from "@devdigest/shared";
import { SEV_COLOR, SEV_COLOR_FALLBACK } from "./constants";
import { lineLabel } from "./helpers";
import { githubBlobUrl } from "../../../../../../../lib/github-urls";
import { s } from "./styles";
import { FindingEvalCaseDialog } from "@/components/evals/FindingEvalCaseDialog";
import { REVIEW_CURRENT_REVISION_ID } from "@/components/reviews/review-current-revision";

export function FindingCard({
  f,
  focused,
  defaultExpanded,
  inline,
  onAction,
  pending,
  repoFullName,
  headSha,
  evalEligible,
  learnUnavailableReason,
  reviewHref = "#" + REVIEW_CURRENT_REVISION_ID,
}: {
  f: FindingRecord;
  focused?: boolean;
  defaultExpanded?: boolean;
  inline?: boolean;
  onAction?: (action: FindingActionKind, reply?: string) => void;
  pending?: boolean;
  repoFullName?: string | null;
  headSha?: string | null;
  evalEligible?: boolean;
  learnUnavailableReason?: string;
  reviewHref?: string;
}) {
  const t = useTranslations("prReview");
  const [expanded, setExpanded] = React.useState(defaultExpanded ?? false);
  const [evalOpen, setEvalOpen] = React.useState(false);
  const sevColor = SEV_COLOR[f.severity] ?? SEV_COLOR_FALLBACK;
  const fileHref =
    repoFullName && headSha
      ? githubBlobUrl(repoFullName, headSha, f.file, f.start_line, f.end_line)
      : undefined;
  const accepted = !!f.accepted_at;
  const dismissed = !!f.dismissed_at;
  const muted = accepted || dismissed;
  const learnDescriptionId = React.useId();
  const Header = inline ? "button" : "div";

  return (
    <div data-finding-id={f.id} style={s.card(!!focused, sevColor, muted)}>
      <Header
        type={inline ? "button" : undefined}
        aria-expanded={inline ? expanded : undefined}
        onClick={() => setExpanded((e) => !e)}
        style={inline ? { ...s.header, ...s.inlineHeader } : s.header}
      >
        <span style={s.badgeWrap}>
          <SeverityBadge severity={f.severity as Severity} compact={!inline} />
        </span>
        <span style={s.headerMain}>
          <span style={s.titleRow}>
            <span style={s.title(muted, dismissed)}>{f.title}</span>
            <CategoryTag category={f.category as Category} />
            {accepted && <span style={s.acceptedTag}>{t("finding.accepted")}</span>}
            {dismissed && <span style={s.dismissedTag}>{t("finding.dismissed")}</span>}
          </span>
          <span style={s.metaRow}>
            {inline ? (
              <span className="mono" style={s.lineReference}>{t("smartDiff.lineReference", { line: lineLabel(f) })}</span>
            ) : (
              <MonoLink href={fileHref}>{f.file}:{lineLabel(f)}</MonoLink>
            )}
            <ConfidenceNum value={f.confidence} />
          </span>
        </span>
        {inline ? <Icon.ChevronDown size={16} style={s.chevron(expanded)} aria-hidden /> :
          <Button kind="ghost" size="sm" type="button" aria-label={expanded ? "Collapse finding" : "Expand finding"}
            aria-expanded={expanded} onClick={(event) => {
              event.stopPropagation();
              setExpanded((value) => !value);
            }}><Icon.ChevronDown size={16} style={s.chevron(expanded)} aria-hidden /></Button>}
      </Header>

      {expanded && (
        <div style={s.body}>
          <div style={s.prose}>
            <Markdown>{f.rationale}</Markdown>
          </div>
          {f.suggestion && (
            <div style={s.suggestionWrap}>
              <div style={s.suggestionLabel}>{t("finding.suggestedFix")}</div>
              <div style={s.prose}>
                <Markdown>{f.suggestion}</Markdown>
              </div>
            </div>
          )}

          <div style={s.actions}>
            <Button
              kind="secondary"
              size="sm"
              icon="Check"
              disabled={pending}
              active={accepted}
              onClick={() => onAction?.("accept")}
            >
              {t("finding.accept")}
            </Button>
            <Button
              kind="ghost"
              size="sm"
              icon="X"
              disabled={pending}
              active={dismissed}
              onClick={() => onAction?.("dismiss")}
            >
              {t("finding.dismiss")}
            </Button>
            {learnUnavailableReason && <Button kind="ghost" size="sm" type="button" disabled
              aria-describedby={learnDescriptionId}>Learn</Button>}
            {muted && evalEligible && <Button
              kind="ghost" size="sm" icon="FlaskConical" type="button" disabled={pending}
              onClick={() => setEvalOpen(true)}
            >Turn into eval case</Button>}
          </div>
          {learnUnavailableReason && <small id={learnDescriptionId}>{learnUnavailableReason}</small>}
        </div>
      )}
      {evalOpen && <FindingEvalCaseDialog findingId={f.id} reviewHref={reviewHref}
        onClose={() => setEvalOpen(false)} />}
    </div>
  );
}

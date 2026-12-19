"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Icon } from "@devdigest/ui";
import { AgentPicker } from "@/components/reviews/AgentPicker";
import { REVIEW_CURRENT_REVISION_ID } from "./constants";
import styles from "./picker.module.css";

export function RunReviewDropdown({
  prId,
  size = "sm",
  kind = "primary",
  warnMerged = false,
  onRunStart,
  onRunsStarted,
  onRunSettled,
}: {
  prId: string;
  size?: "sm" | "md" | "lg";
  kind?: "primary" | "secondary";
  warnMerged?: boolean;
  onRunStart?: () => void;
  onRunsStarted?: (runIds: string[]) => void;
  onRunSettled?: () => void;
}) {
  const t = useTranslations("prReview");
  const router = useRouter();

  return <details className={styles.dropdown}>
    <summary id={REVIEW_CURRENT_REVISION_ID} data-kind={kind} data-size={size} className={styles.trigger}>
      <Icon.Sparkles size={14} aria-hidden />
      {t("runReview.runReview")}
      <Icon.ChevronDown size={13} aria-hidden />
    </summary>
    <div className={styles.panel}>
      {warnMerged && <p>{t("runReview.mergedWarning")}</p>}
      <AgentPicker key={prId} prId={prId} compact onStart={onRunStart} onSettled={onRunSettled}
        onStarted={(response) => {
          onRunsStarted?.(response.runs.map(({ run_id }) => run_id));
          if (response.multi_agent_run_id) router.push(`/multi-agent/${response.multi_agent_run_id}`);
        }} />
    </div>
  </details>;
}

"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { Button, Icon } from "@devdigest/ui";
import type { AgentPerformanceRange } from "@devdigest/shared";
import { customPeriod, type CustomDates } from "./period";
import styles from "./agent-performance.module.css";

const blankDates: CustomDates = { start: "", end: "" };

export function PeriodControl({ range, onChange }: {
  range: AgentPerformanceRange;
  onChange: (range: AgentPerformanceRange) => void;
}) {
  const t = useTranslations("agentPerformance.period");
  const invalidId = useId();
  const [appliedDates, setAppliedDates] = useState(blankDates);
  const [draft, setDraft] = useState<CustomDates | null>(null);
  const [invalid, setInvalid] = useState(false);
  const zone = draft || range.mode === "custom" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "";

  function editDates() {
    setInvalid(false);
    setDraft(appliedDates);
  }

  return <div className={styles.period}>
    <div className={styles.periodActions}>
      <label className={styles.rangeSelect}>
        <Icon.Calendar size={16} aria-hidden />
        <select aria-label={t("label")} value={draft ? "custom" : range.mode} onChange={(event) => {
          const mode = event.target.value;
          if (mode === "custom") {
            editDates();
          } else if (mode === "1d" || mode === "30d") {
            setDraft(null);
            onChange({ mode });
          }
        }}>
          <option value="1d">{t("day")}</option>
          <option value="30d">{t("month")}</option>
          <option value="custom">{t("custom")}</option>
        </select>
      </label>
      {range.mode === "custom" && !draft && (
        <Button size="sm" kind="secondary" onClick={editDates}>{t("edit")}</Button>
      )}
    </div>
    {range.mode === "custom" && <p className={styles.note}>{t("selected", { ...appliedDates, zone })}</p>}
    {draft && <form className={styles.dateForm} noValidate onSubmit={(event) => {
      event.preventDefault();
      const next = customPeriod(draft);
      if (!next) {
        setInvalid(true);
        return;
      }
      setAppliedDates(draft);
      setDraft(null);
      onChange(next);
    }}>
      <div className={styles.dateFields}>
        <label>{t("start")}<input type="date" value={draft.start} aria-invalid={invalid}
          aria-describedby={invalid ? invalidId : undefined}
          onChange={(event) => setDraft({ ...draft, start: event.target.value })} /></label>
        <label>{t("end")}<input type="date" value={draft.end} aria-invalid={invalid}
          aria-describedby={invalid ? invalidId : undefined}
          onChange={(event) => setDraft({ ...draft, end: event.target.value })} /></label>
      </div>
      <p className={styles.note}>{t("zone", { zone })}</p>
      {invalid && <p id={invalidId} role="alert">{t("invalid")}</p>}
      <div className={styles.periodActions}>
        <Button type="submit" size="sm">{t("apply")}</Button>
        <Button type="button" size="sm" kind="secondary" onClick={() => setDraft(null)}>{t("cancel")}</Button>
      </div>
    </form>}
  </div>;
}

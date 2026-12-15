import { useState } from "react";
import Link from "next/link";
import { Button, Icon } from "@devdigest/ui";
import type { EvalCaseSummary } from "@devdigest/shared";
import { useSaveEvalCase } from "@/lib/hooks/evals";
import { EvalDialog, EvalError } from "./EvalDialog";
import { evalLocation, evalTime, expectationLabel } from "./eval-format";
import styles from "./evals.module.css";

function CaseStatus({ item }: { item: EvalCaseSummary }) {
  const result = item.latest?.revision === item.revision ? item.latest : null;
  const status = item.state === "archived" ? "Archived" : item.state === "legacy" ? "Legacy" : item.state === "draft" ? "Draft"
    : result ? (result.passed ? "Passed" : "Failed") : "Unrun";
  const Glyph = status === "Passed" ? Icon.CheckCircle : status === "Failed" ? Icon.XCircle : Icon.Clock;
  return <span className={styles.caseStatus} data-status={status}>
    <Glyph size={14} aria-hidden />{status}
  </span>;
}

export function EvalCaseList({ cases, excluded, onToggle, onOpen }: {
  cases: EvalCaseSummary[];
  excluded?: ReadonlySet<string>;
  onToggle?: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  const [target, setTarget] = useState<EvalCaseSummary>();
  const save = useSaveEvalCase();
  function archive(item: EvalCaseSummary, archived: boolean) {
    save.mutate({ id: item.id, archive: { revision: item.revision, archived } }, {
      onSuccess: () => setTarget(undefined),
    });
  }
  return <><ul className={styles.list}>{cases.map((item) => <li key={item.id} className={styles.row}>
    {onToggle && item.state === "active" && <input type="checkbox" className={styles.caseCheckbox}
      aria-label={`Include ${item.name} in next run`} checked={!excluded?.has(item.id)} onChange={() => onToggle(item.id)} />}
    <div className={styles.caseInfo}>
      <div className={styles.caseTitle}><strong>{item.name}</strong><CaseStatus item={item} />
        {item.state === "active" && item.inLatestRun === false && <span className={styles.caseStatus}>Not in latest run</span>}
      </div>
      <p className={styles.caseMeta}>
        {item.expectation && <><span>{expectationLabel(item.expectation.kind)}</span>
          <span className={styles.mono}>{evalLocation(item.expectation)}</span></>}
        <span>r{item.revision}</span>
      </p>
      {item.latest && <p className={styles.caseMeta}>
        <Link href={"/eval/runs/" + item.latest.runId}>
          {item.latest.revision === item.revision ? "Last scored run" : `Earlier result (r${item.latest.revision}): ${item.latest.passed ? "Passed" : "Failed"}`}
        </Link>
        {item.latest.ranAt && <time dateTime={item.latest.ranAt}>{evalTime(item.latest.ranAt)}</time>}
      </p>}
    </div>
    <div className={styles.actions}>
      <Button type="button" size="sm" onClick={() => onOpen(item.id)}>
        {item.state === "draft" ? "Review draft" : "Open case"}
      </Button>
      <Button type="button" size="sm" disabled={save.isPending}
        aria-label={`${item.state === "archived" ? "Restore" : "Archive"} ${item.name}`}
        onClick={() => { save.reset(); setTarget(item); }}>
        {item.state === "archived" ? "Restore" : "Archive"}
      </Button>
    </div>
  </li>)}</ul>
    {target && <EvalDialog title={target.state === "archived" ? "Restore eval case" : "Archive eval case"}
      onClose={() => { if (!save.isPending) setTarget(undefined); }}>
      <p><strong>{target.name}</strong></p>
      <p>{target.state === "archived" ? "Return this case to its previous state."
        : "Remove this case from the active list. Its saved run evidence stays available."}</p>
      {save.error && <EvalError message={save.error.message} />}
      <div className={styles.actions}>
        <Button type="button" disabled={save.isPending} onClick={() => setTarget(undefined)}>Cancel</Button>
        <Button type="button" kind={target.state === "archived" ? "primary" : "danger"} loading={save.isPending}
          onClick={() => archive(target, target.state !== "archived")}>
          {target.state === "archived" ? "Restore case" : "Archive case"}
        </Button>
      </div>
    </EvalDialog>}
  </>;
}

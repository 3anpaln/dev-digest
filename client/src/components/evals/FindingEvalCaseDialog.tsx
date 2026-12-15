"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@devdigest/ui";
import type { EvalCaseDetail } from "@devdigest/shared";
import { useFindingEvalPreview, useSaveEvalCase } from "@/lib/hooks/evals";
import { ApiError } from "@/lib/api";
import { EvalCaseSource } from "./EvalCaseSource";
import { EvalDialog, EvalError, EvalWorkspaceGate } from "./EvalDialog";
import { evalLocation, evalOwnerHref, expectationLabel } from "./eval-format";
import styles from "./evals.module.css";

type FindingDialogProps = { findingId: string; reviewHref: string; onClose: () => void };

export function FindingEvalCaseDialog(props: FindingDialogProps) {
  const { onClose } = props;
  return <EvalDialog title="Turn into eval case" onClose={onClose}>
    <EvalWorkspaceGate><FindingPreview {...props} /></EvalWorkspaceGate>
  </EvalDialog>;
}

function FindingPreview({ findingId, reviewHref, onClose }: FindingDialogProps) {
  const preview = useFindingEvalPreview(findingId);
  const save = useSaveEvalCase();
  const [destination, setDestination] = useState("");
  const [saved, setSaved] = useState<EvalCaseDetail>();
  const source = preview.data;
  const chosen = source?.destinations.find(({ id }) => id === destination) ?? source?.destinations[0];

  return <>
    {saved ? <>
      <p role="status">{saved.state === "draft" ? "Draft saved. Confirm it in Evals before running." : "Eval case saved."}</p>
      <Link href={evalOwnerHref(saved.owner)}>Open Evals</Link>
    </> : <>
      {preview.isPending && <p role="status">Loading the original review input…</p>}
      {preview.isError && <EvalError message={preview.error.message}>
        {unavailable(preview.error)
          ? <a href={reviewHref} onClick={onClose}>Review the current revision</a>
          : <Button type="button" size="sm" onClick={() => void preview.refetch()}>Retry</Button>}
      </EvalError>}
      {!preview.isError && source && chosen && <>
        <h3>{source.name}</h3>
        <EvalCaseSource source={source.source} metadata={source.fixture.metadata} />
        <p>{expectationLabel(source.expectation.kind)}{" · "}{source.state === "draft" ? "Draft" : "Active"}</p>
        <p className={styles.mono}>{evalLocation(source.expectation)}</p>
        <label>Save to
          <select value={chosen.id} disabled={save.isPending} onChange={(event) => setDestination(event.target.value)}>
            {source.destinations.map(({ id, kind, name }) => <option key={id} value={id}>{name} ({kind})</option>)}
          </select>
        </label>
        <details open>
          <summary>Frozen review input</summary>
          <pre className={styles.code}>{source.fixture.rawDiff}</pre>
        </details>
        {source.fixture.omissions.length > 0 && <p className={styles.muted}>Unavailable context: {source.fixture.omissions.join(", ")}</p>}
        {save.isError && <EvalError message={save.error.message}>
          {unavailable(save.error) ? <a href={reviewHref} onClick={onClose}>Review the current revision</a>
            : save.error instanceof ApiError && save.error.status === 409 && <Button type="button" size="sm" onClick={() => {
            save.reset();
            void preview.refetch();
          }}>Refresh preview</Button>}
        </EvalError>}
        <div className={styles.actions}>
          <Button kind="secondary" type="button" onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="button" disabled={save.isPending || preview.isFetching ||
            (save.error instanceof ApiError && save.error.status === 409)} onClick={() => save.mutate({
            findingId, preview: { source: source.source, owner: { id: chosen.id, kind: chosen.kind } },
          }, { onSuccess: setSaved })}>{save.isPending ? "Saving…" : "Save eval case"}</Button>
        </div>
      </>}
    </>}
  </>;
}

function unavailable(error: Error) {
  return error instanceof ApiError && error.code === "eval_replay_unavailable";
}

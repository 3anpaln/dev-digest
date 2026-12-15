"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@devdigest/ui";
import type { EvalCaseDetail, EvalDatasetOwner, EvalExpectation } from "@devdigest/shared";
import { useEvalCase, useSaveEvalCase } from "@/lib/hooks/evals";
import { EvalCaseSource } from "./EvalCaseSource";
import { EvalDialog, EvalError } from "./EvalDialog";
import { expectationLabel, evalLocation } from "./eval-format";
import styles from "./evals.module.css";

export function EvalCaseEditor({ owner, caseId, onClose }: {
  owner: EvalDatasetOwner; caseId?: string; onClose: () => void;
}) {
  const detail = useEvalCase(caseId);
  return <EvalDialog title={caseId ? "Eval case" : "New skill eval case"} onClose={onClose}>
    {caseId && detail.isPending && <p role="status">Loading case…</p>}
    {caseId && detail.isError && <EvalError message={detail.error.message}>
      <Button type="button" onClick={() => void detail.refetch()}>Retry</Button>
    </EvalError>}
    {(!caseId || detail.data) && <CaseForm key={detail.data?.id ?? "new"} owner={owner}
      saved={detail.data} onClose={onClose} />}
  </EvalDialog>;
}

function CaseForm({ owner, saved, onClose }: { owner: EvalDatasetOwner; saved?: EvalCaseDetail; onClose: () => void }) {
  const write = useSaveEvalCase();
  const location = saved?.expectation?.kind === "clean" ? undefined : saved?.expectation;
  const [name, setName] = useState(saved?.name ?? "");
  const [kind, setKind] = useState<EvalExpectation["kind"]>(saved?.expectation?.kind ?? "must_find");
  const [file, setFile] = useState(location?.file ?? "");
  const [start, setStart] = useState(location?.startLine.toString() ?? "");
  const [end, setEnd] = useState(location?.endLine.toString() ?? "");
  const [rawDiff, setRawDiff] = useState("");
  const [description, setDescription] = useState("");
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState(saved?.notes ?? "");
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const confirmNotice = useRef<HTMLParagraphElement>(null);
  const confirmTrigger = useRef<HTMLButtonElement | null>(null);
  const restoreConfirmFocus = useRef(false);
  const archived = saved?.state === "archived";
  const readOnly = Boolean(saved && (!saved.fixture || !saved.expectation || saved.state === "legacy" || archived));

  useEffect(() => {
    if (confirming) confirmNotice.current?.focus();
    else if (restoreConfirmFocus.current) {
      confirmTrigger.current?.focus();
      restoreConfirmFocus.current = false;
    }
  }, [confirming]);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const startLine = Number(start);
    const endLine = end ? Number(end) : startLine;
    if (kind !== "clean" && (!file.trim() || !Number.isInteger(startLine) || startLine < 1
      || !Number.isInteger(endLine) || endLine < startLine || endLine > 2147483647)) {
      setError("Enter a file and a valid line range.");
      return;
    }
    const expectation: EvalExpectation = kind === "clean" ? { kind } : { kind, file, startLine, endLine };
    setError("");
    const fields = { name, expectation, notes };
    if (saved) write.mutate({ id: saved.id, edit: { ...fields, revision: saved.revision } }, { onSuccess: onClose });
    else write.mutate({ manual: { ...fields, owner, rawDiff, title: title || undefined, description: description || undefined } }, { onSuccess: onClose });
  }
  return <form className={styles.stack} onSubmit={submit}>
    {saved && <p className={styles.muted}>Revision {saved.revision} · {saved.state}</p>}
    {saved?.source && <EvalCaseSource source={saved.source} metadata={saved.fixture?.metadata} />}
    {readOnly && <p role="status">{archived ? "Restore this case to edit it." : "This case lacks verified replay evidence. It is excluded from new runs."}</p>}
    {saved?.legacy && <details>
      <summary>Legacy input and run history</summary>
      {saved.legacy.rawDiff && <pre className={styles.code}>{saved.legacy.rawDiff}</pre>}
      <pre className={styles.code}>{JSON.stringify(saved.legacy.expectedOutput, null, 2)}</pre>
      {saved.legacy.runs.map((run) => <details key={run.id}>
        <summary>{new Date(run.ranAt).toLocaleString()} · {run.passed == null ? "Unscored" : run.passed ? "Passed" : "Failed"}</summary>
        <pre className={styles.code}>{JSON.stringify(run.actualOutput, null, 2)}</pre>
      </details>)}
    </details>}
    <label>Case name<input required value={name} disabled={readOnly || write.isPending} maxLength={200} onChange={({ target }) => setName(target.value)} /></label>
    {saved?.expectation || !saved ? <label>Expectation
      <select value={kind} disabled={!!saved || write.isPending} onChange={({ target }) => setKind(target.value as EvalExpectation["kind"])}>
        {(["must_find", "must_not_flag", "clean"] as const).map((value) =>
          <option key={value} value={value}>{expectationLabel(value)}</option>)}
      </select>
    </label> : null}
    {!readOnly && kind !== "clean" && <div className={styles.grid}>
      <label>File<input required value={file} maxLength={1024} onChange={({ target }) => setFile(target.value)} /></label>
      <label>Start line<input type="number" required min={1} value={start} onChange={({ target }) => setStart(target.value)} /></label>
      <label>End line<input type="number" min={1} value={end} onChange={({ target }) => setEnd(target.value)} /></label>
    </div>}
    {!saved && <>
      <label>Unified diff<textarea required value={rawDiff} maxLength={524288} onChange={({ target }) => setRawDiff(target.value)} /></label>
      <label>PR title (optional)<input value={title} maxLength={1000} onChange={({ target }) => setTitle(target.value)} /></label>
      <label>PR description (optional)<textarea value={description} maxLength={32000} onChange={({ target }) => setDescription(target.value)} /></label>
    </>}
    {saved?.fixture && <details>
      <summary>Frozen review input{saved.expectation && " · " + evalLocation(saved.expectation)}</summary>
      <pre className={styles.code}>{saved.fixture.rawDiff}</pre>
      {!!saved.fixture.omissions.length && <p className={styles.muted}>Unavailable context: {saved.fixture.omissions.join(", ")}</p>}
    </details>}
    {(!readOnly || archived) && <label>Notes<textarea value={notes} readOnly={archived} maxLength={4000}
      onChange={({ target }) => setNotes(target.value)} /></label>}
    {(error || write.error) && <EvalError message={error || write.error?.message || ""} />}
    {confirming ? <div className={styles.stack}>
      <p ref={confirmNotice} tabIndex={-1}>Confirm this saved draft so future runs score its expectation.</p>
      <div className={styles.actions}>
        <Button type="button" onClick={() => {
          restoreConfirmFocus.current = true;
          setConfirming(false);
        }}>Keep draft</Button>
        <Button kind="primary" type="button" disabled={write.isPending} onClick={() => {
          if (saved) write.mutate({ id: saved.id, confirm: saved.revision }, { onSuccess: onClose });
        }}>Confirm eval case</Button>
      </div>
    </div> : <div className={styles.actions} ref={(node) => {
      confirmTrigger.current = node?.querySelector("button[data-confirm-draft]") ?? null;
    }}>
      <Button type="button" onClick={onClose}>Cancel</Button>
      {saved?.state === "draft" && !readOnly && <Button type="button" data-confirm-draft disabled={write.isPending} onClick={() => {
        setConfirming(true);
        write.reset();
      }}>Confirm draft</Button>}
      {!readOnly && <Button type="submit" kind="primary" disabled={write.isPending}>Save eval case</Button>}
    </div>}
  </form>;
}

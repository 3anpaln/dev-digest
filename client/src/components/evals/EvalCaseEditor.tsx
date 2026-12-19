"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@devdigest/ui";
import type { EvalCaseDetail, EvalDatasetOwner, EvalExpectation } from "@devdigest/shared";
import { useEvalCase, useManualCasePreview, useSaveEvalCase } from "@/lib/hooks/evals";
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
  const preview = useManualCasePreview();
  const location = saved?.expectation?.kind === "clean" ? undefined : saved?.expectation;
  const [name, setName] = useState(saved?.name ?? "");
  const [kind, setKind] = useState<EvalExpectation["kind"]>(saved?.expectation?.kind ?? "must_find");
  const [file, setFile] = useState(location?.file ?? "");
  const [start, setStart] = useState(location?.startLine.toString() ?? "");
  const [end, setEnd] = useState(location?.endLine.toString() ?? "");
  const [spanIndex, setSpanIndex] = useState(0);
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
  const previewFile = preview.data?.files.find(({ path }) => path === file);
  const selectedSpan = previewFile?.spans[spanIndex];
  const startLine = Number(start);
  const endLine = end ? Number(end) : startLine;
  const rangeIsValid = !!file.trim() && Number.isInteger(startLine) && startLine >= 1
    && Number.isInteger(endLine) && endLine >= startLine && endLine <= 2147483647;
  const rangeInPreview = !!selectedSpan && startLine >= selectedSpan.startLine && endLine <= selectedSpan.endLine;

  useEffect(() => {
    if (confirming) confirmNotice.current?.focus();
    else if (restoreConfirmFocus.current) {
      confirmTrigger.current?.focus();
      restoreConfirmFocus.current = false;
    }
  }, [confirming]);

  function selectSpan(path: string, index: number) {
    const span = preview.data?.files.find((entry) => entry.path === path)?.spans[index];
    setFile(path);
    setSpanIndex(index);
    setStart(span?.startLine.toString() ?? "");
    setEnd("");
    setError("");
  }

  function requestPreview() {
    selectSpan("", 0);
    if (new TextEncoder().encode(rawDiff).byteLength > 524288) {
      setError("The frozen input exceeds 512 KiB.");
      return;
    }
    preview.mutate({ owner, rawDiff, title: title || undefined, description: description || undefined });
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!saved && !preview.data) {
      setError("Preview the unified diff before saving.");
      return;
    }
    if (kind !== "clean" && (!rangeIsValid || (!saved && !rangeInPreview))) {
      setError(saved ? "Enter a file and a valid line range." : "Choose a file and enter a range within its selected new-side span.");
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
      <select value={kind} disabled={!!saved || write.isPending} onChange={({ target }) => {
        setKind(target.value as EvalExpectation["kind"]);
        selectSpan("", 0);
      }}>
        {(["must_find", "must_not_flag", "clean"] as const).map((value) =>
          <option key={value} value={value}>{expectationLabel(value)}</option>)}
      </select>
    </label> : null}
    {saved && !readOnly && kind !== "clean" && <div className={styles.grid}>
      <label>File<input required value={file} maxLength={1024} onChange={({ target }) => setFile(target.value)} /></label>
      <label>Start line<input type="number" required min={1} value={start} onChange={({ target }) => setStart(target.value)} /></label>
      <label>End line<input type="number" min={1} value={end} onChange={({ target }) => setEnd(target.value)} /></label>
    </div>}
    {!saved && <>
      <label>Unified diff<textarea required value={rawDiff} disabled={write.isPending} onChange={({ target }) => {
        setRawDiff(target.value);
        preview.reset();
        write.reset();
        selectSpan("", 0);
      }} /></label>
      <div className={styles.heading}>
        <Button type="button" disabled={!rawDiff.trim() || preview.isPending || write.isPending}
          onClick={requestPreview}>Preview diff</Button>
        {preview.isPending && <p role="status">Parsing diff…</p>}
        {preview.data && <p role="status">{preview.data.files.length} {preview.data.files.length === 1 ? "file" : "files"} with selectable new-side lines</p>}
      </div>
      {kind !== "clean" && preview.data && (preview.data.files.length ? <>
        <label>File<select value={file} disabled={write.isPending} onChange={({ target }) => selectSpan(target.value, 0)}>
          <option value="">Choose a file</option>
          {preview.data.files.map(({ path }) => <option key={path}>{path}</option>)}
        </select></label>
        {previewFile && selectedSpan && <>
          <label>New-side span<select value={spanIndex} disabled={write.isPending}
            onChange={({ target }) => selectSpan(file, Number(target.value))}>
            {previewFile.spans.map(({ startLine: first, endLine: last }, index) => <option key={first} value={index}>
              {first === last ? `Line ${first}` : `Lines ${first}–${last}`}
            </option>)}
          </select></label>
          <div className={styles.grid}>
            <label>Start line<input type="number" value={start} disabled={write.isPending} onChange={({ target }) => {
              setStart(target.value);
              setError("");
            }} /></label>
            <label>End line (optional)<input type="number" value={end} disabled={write.isPending} onChange={({ target }) => {
              setEnd(target.value);
              setError("");
            }} /></label>
          </div>
          {rangeIsValid && rangeInPreview && <p role="status" className={styles.mono}>
            Expected location {evalLocation({ kind, file, startLine, endLine })}
          </p>}
          <details key={file}>
            <summary>Preview selected file diff</summary>
            <pre className={styles.code}>{rawDiff.slice(...previewFile.rawRange)}</pre>
          </details>
        </>}
      </> : <p>This diff supports an expectation for the entire diff.</p>)}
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
    {(error || preview.error || write.error) && <EvalError message={error || preview.error?.message || write.error?.message || ""} />}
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

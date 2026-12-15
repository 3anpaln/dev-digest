"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@devdigest/ui";
import type { EvalDatasetOwner, EvalDatasetRunSummary, EvalModel, EvalRunOptions } from "@devdigest/shared";
import { useEvalPreview, useStartEvalRun } from "@/lib/hooks/evals";
import { EvalDialog, EvalError } from "./EvalDialog";
import { evalVersion, usd } from "./eval-format";
import styles from "./evals.module.css";

const modelKey = ({ provider, model }: { provider: string; model: string }) => provider + ":" + model;
export function EvalRunDialog({ agentId, owner, baseline, caseIds, onClose, onStarted }: {
  agentId: string;
  owner: EvalDatasetOwner;
  baseline?: EvalDatasetRunSummary;
  caseIds?: string[];
  onClose: () => void;
  onStarted: (id: string) => void;
}) {
  const { mutate: loadPreview, isPending, error: previewError, data: preview } = useEvalPreview(agentId);
  const start = useStartEvalRun(agentId);
  const [choice, setChoice] = useState("default");
  const [explicitModel, setExplicitModel] = useState<EvalModel>();
  const [allowRetry, setAllowRetry] = useState(false);
  const request = useRef<{ planId: string; requestId: string } | null>(null);
  const options: EvalRunOptions = { owner, baselineId: baseline?.id, caseIds, allowRetry,
    ...(choice === "saved" ? { useSavedModel: true } : {}),
    ...(explicitModel && { model: explicitModel }),
  };
  const issue = previewError?.message ?? preview?.issue ?? start.error?.message;
  const selectedModelUnavailable = explicitModel && preview &&
    !preview.models.some((model) => modelKey(model) === modelKey(explicitModel));

  function refresh(next: EvalRunOptions) {
    start.reset();
    loadPreview(next);
  }

  useEffect(() => {
    loadPreview({ owner: { kind: owner.kind, id: owner.id }, baselineId: baseline?.id, caseIds, allowRetry: false });
  }, [loadPreview, owner.kind, owner.id, baseline?.id, caseIds]);

  return <EvalDialog title={baseline ? "Replay baseline" : "Run evaluations"} onClose={onClose}>
    <label>Model for this run
      <select value={choice} disabled={isPending || start.isPending || !preview} onChange={({ target }) => {
        setChoice(target.value);
        const model = preview?.models.find((item) => "model:" + modelKey(item) === target.value);
        setExplicitModel(model);
        refresh({ ...options, model, useSavedModel: target.value === "saved" });
      }}>
        <option value="default">{baseline ? "Use baseline model" : "Lowest estimated cost"}</option>
        <option value="saved">Use saved agent model</option>
        {selectedModelUnavailable && <option value={choice} disabled>{modelKey(explicitModel)} · unavailable</option>}
        {preview?.models.map((model) => <option key={modelKey(model)} value={"model:" + modelKey(model)}>
          {model.provider}/{model.model}
        </option>)}
      </select>
    </label>
    <label><input type="checkbox" checked={allowRetry} disabled={isPending || start.isPending} onChange={({ target }) => {
      setAllowRetry(target.checked);
      refresh({ ...options, allowRetry: target.checked });
    }} /> Allow one retry per failed request</label>
    {isPending && <p role="status">Planning model requests…</p>}
    {issue && <EvalError message={issue} />}
    {preview && <dl className={styles.metrics}>
      <div><dt>Dataset</dt><dd title={preview.datasetVersion}>{evalVersion(preview.datasetVersion)}</dd></div>
      <div><dt>Cases</dt><dd>{preview.cases}</dd></div>
      <div><dt>Planned requests</dt><dd>{preview.plannedRequests ?? "—"}</dd></div>
      <div><dt>Maximum attempts</dt><dd>{preview.maxAttempts ?? "—"}</dd></div>
      <div><dt>Estimated cost</dt><dd>{preview.estimatedCost === null ? "Unavailable" : usd(preview.estimatedCost)}</dd></div>
    </dl>}
    {preview?.configuration && <p>Effective model <strong>{preview.configuration.model.provider}/{preview.configuration.model.model}</strong></p>}
    {baseline && <p>Saved baseline model <strong>{baseline.configuration.model.provider}/{baseline.configuration.model.model}</strong></p>}
    {baseline && preview?.configuration && <p>{preview.differences.length
      ? "Changes from baseline: " + preview.differences.join(", ") : "Configuration matches the baseline."}</p>}
    <div className={styles.actions}>
      <Button type="button" onClick={onClose}>Cancel</Button>
      {(previewError || start.isError) && <Button type="button" disabled={isPending || start.isPending}
        onClick={() => refresh(options)}>Refresh preview</Button>}
      <Button type="button" kind="primary" disabled={!preview?.planId || start.isPending || isPending}
        onClick={() => {
          if (!preview?.planId) return;
          if (request.current?.planId !== preview.planId) {
            request.current = { planId: preview.planId, requestId: crypto.randomUUID() };
          }
          start.mutate({ options, ...request.current }, {
            onSuccess: (run) => onStarted(run.id),
          });
        }}>{start.isPending ? "Starting…" : "Start eval run"}</Button>
    </div>
  </EvalDialog>;
}

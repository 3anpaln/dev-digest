import type { EvalDatasetOwner, EvalDatasetRunSummary, EvalExpectation } from "@devdigest/shared";

export function evalOwnerHref(owner: EvalDatasetOwner) {
  return owner.kind === "agent" ? "/agents/" + owner.id + "?tab=evals"
    : "/skills?" + new URLSearchParams({ skill: owner.id, tab: "evals" }).toString();
}

export const evalVersion = (value: string) => value.slice(0, 10);
export const evalRate = (value: number | null | undefined) => value == null ? "—" : Math.round(value * 100) + "%";
export const usd = (value: number | null | undefined) => value == null ? "—" : "$" + value.toFixed(value === 0 ? 2 : 4);
export const evalTime = (value: string) => new Date(value).toLocaleString();
export const evalCost = (run: EvalDatasetRunSummary) => run.cost.complete ? usd(run.cost.knownUsd)
  : run.cost.knownUsd == null ? "Unknown" : usd(run.cost.knownUsd) + " known";

export function evalLocation(expectation: EvalExpectation) {
  return expectation.kind === "clean" ? "Entire diff"
    : expectation.file + ":" + expectation.startLine
      + (expectation.endLine === expectation.startLine ? "" : "–" + expectation.endLine);
}

export const expectationLabel = (kind: EvalExpectation["kind"]) =>
  ({ must_find: "Must find", must_not_flag: "Must not flag", clean: "Expect no findings" })[kind];

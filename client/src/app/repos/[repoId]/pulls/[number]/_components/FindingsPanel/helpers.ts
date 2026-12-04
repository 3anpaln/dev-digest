import type { FindingRecord, Severity } from "@devdigest/shared";
import { SEVERITY_ORDER } from "@/lib/finding-severity";
import { LOW_CONFIDENCE_THRESHOLD } from "./constants";

export function visibleFindings(
  findings: FindingRecord[],
  hideLow: boolean,
  severity: Severity | null = null,
): FindingRecord[] {
  return findings
    .filter((finding) => (
      (severity === null || finding.severity === severity) &&
      (!hideLow || finding.confidence >= LOW_CONFIDENCE_THRESHOLD)
    ))
    .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9));
}

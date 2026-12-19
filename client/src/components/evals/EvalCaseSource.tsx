import Link from "next/link";
import type { EvalFixture, EvalSource } from "@devdigest/shared";
import { evalTime } from "./eval-format";
import styles from "./evals.module.css";

export function EvalCaseSource({ source, metadata }: { source: EvalSource; metadata?: EvalFixture["metadata"] }) {
  const prLabel = metadata?.number ? "PR #" + metadata.number : metadata?.title;
  const prHref = metadata?.repoId && metadata.number
    ? `/repos/${metadata.repoId}/pulls/${metadata.number}?tab=findings#review-run-${source.runId}`
    : undefined;
  return <div>
    <p>Source: {source.decision === "accepted" ? "Accepted finding" : "Dismissed finding"}
      {prLabel && <> · {prHref ? <Link href={prHref}>{prLabel}</Link> : prLabel}
        {metadata?.number && metadata.title && " · " + metadata.title}</>}</p>
    <details>
      <summary>Source identifiers</summary>
      <dl className={styles.source}>
        <dt>Finding ID</dt><dd className={styles.mono}>{source.findingId}</dd>
        <dt>Review run ID</dt><dd className={styles.mono}>{source.runId}</dd>
        <dt>Producing agent ID</dt><dd className={styles.mono}>{source.agentId}</dd>
        <dt>Decision recorded</dt><dd>{evalTime(source.decidedAt)}</dd>
      </dl>
    </details>
  </div>;
}

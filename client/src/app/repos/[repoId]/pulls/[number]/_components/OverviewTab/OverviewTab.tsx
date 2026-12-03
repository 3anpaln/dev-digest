"use client";

import { SectionLabel } from "@devdigest/ui";
import { BlastRadiusCard } from "./BlastRadiusCard";
import styles from "./overview.module.css";
import { s } from "./styles";

interface OverviewTabProps {
  prBody: string | null | undefined;
  prId: string;
  revision: string;
  repoId: string;
  repoFullName: string | null;
}

export function OverviewTab({ prBody, ...blastProps }: OverviewTabProps) {
  return (
    <div className={prBody ? styles.columns : undefined}>
      {prBody && (
        <section>
          <SectionLabel icon="MessageSquare">Description</SectionLabel>
          <div style={s.descriptionBox}>{prBody}</div>
        </section>
      )}
      <BlastRadiusCard {...blastProps} />
    </div>
  );
}

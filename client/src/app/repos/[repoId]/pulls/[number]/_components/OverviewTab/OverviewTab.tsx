"use client";

import { SectionLabel } from "@devdigest/ui";
import type { ComponentProps } from "react";
import { PrBriefCard } from "./PrBriefCard";
import { s } from "./styles";

interface OverviewTabProps extends ComponentProps<typeof PrBriefCard> {
  prBody: string | null | undefined;
}

export function OverviewTab({ prBody, ...briefProps }: OverviewTabProps) {
  return (
    <>
      <PrBriefCard {...briefProps} />
      {prBody && (
        <section>
          <SectionLabel icon="MessageSquare">Description</SectionLabel>
          <div style={s.descriptionBox}>{prBody}</div>
        </section>
      )}
    </>
  );
}

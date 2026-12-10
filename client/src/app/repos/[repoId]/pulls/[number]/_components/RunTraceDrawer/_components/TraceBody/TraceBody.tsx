/* TraceBody — the Trace tab content: Configuration, Stats, Findings, Prompt
   assembly, Tool calls, and Raw output sections for one persisted RunTrace. */
"use client";

import React from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Badge } from "@devdigest/ui";
import type { RunTrace, FindingRecord } from "@devdigest/shared";
import { PROMPT_COLORS } from "../../constants";
import { formatSeconds, formatTokens } from "../../helpers";
import { s } from "../../styles";
import { TraceSection } from "../TraceSection";
import { ToolCallRow } from "../ToolCallRow";
import { PromptBlock } from "../PromptBlock";
import { FindingsSection } from "../FindingsSection";
import { Row, Stat } from "../atoms";

const costFormat = { style: "currency", currency: "USD" } as const;

export function TraceBody({ trace, findings }: { trace: RunTrace; findings: FindingRecord[] }) {
  const t = useTranslations("runs");
  const format = useFormatter();
  const stats = trace.stats;
  const projectContext = trace.project_context;
  const specs = trace.prompt_assembly.specs;
  const hasAttachedSpecs = projectContext != null || (
    trace.specs_read.length > 0 && specs?.startsWith('## Project context\n<untrusted source="') === true
  );
  let contextTokens: string | undefined;
  if (projectContext?.block_tokens) {
    const { tokens, estimated } = projectContext.block_tokens;
    contextTokens = t(estimated ? "trace.context.estimatedTokens" : "trace.context.tokens", { count: tokens });
  } else if (projectContext?.documents.length) {
    const count = projectContext.documents.reduce((total, document) => total + document.tokens, 0);
    const estimated = projectContext.documents.some((document) => document.estimated);
    contextTokens = t(estimated ? "trace.context.estimatedDocumentTextTokens" : "trace.context.documentTextTokens", { count });
  }
  const errors = trace.log.filter((line) => line.kind === "error");
  const cost = stats.cost_usd;
  let costLabel = "—";
  if (cost != null) {
    costLabel = cost > 0 && cost < 0.01
      ? `<${format.number(0.01, costFormat)}`
      : format.number(cost, costFormat);
  }
  return (
    <>
      <TraceSection icon="Settings" title={t("trace.configuration")}>
        <div style={s.configList}>
          <Row label={t("trace.config.model")}>
            <span className="mono" style={s.configModel}>
              {trace.config.model}
            </span>
          </Row>
          <Row label={t("trace.config.provider")}>
            <span className="mono" style={s.configProvider}>
              {trace.config.provider ?? "—"}
            </span>
          </Row>
          <Row label={t("trace.config.memoryPulled")}>
            <span>{t("trace.config.items", { count: trace.memory_pulled.length })}</span>
          </Row>
          <Row label={t("trace.config.specsRead")}>
            <div style={s.specsWrap}>
              {trace.specs_read.length === 0 ? (
                <span style={s.specsNone}>{t("trace.config.none")}</span>
              ) : (
                trace.specs_read.map((path, index) => {
                  const document = projectContext?.documents[index];
                  const tokens = document?.path === path
                    ? t(document.estimated ? "trace.context.estimatedTokens" : "trace.context.tokens", { count: document.tokens })
                    : t("trace.context.unavailable");
                  return <span key={`${index}:${path}`} className="mono" style={s.spec}>{path} · {tokens}</span>;
                })
              )}
            </div>
          </Row>
          {projectContext && <Row label={t("trace.context.revision")}><code>{projectContext.revision}</code></Row>}
          {projectContext?.input_limit === null && <Row label={t("trace.context.budget")}><span>{t("trace.context.unverified")}</span></Row>}
        </div>
      </TraceSection>

      {errors.length > 0 && (
        <TraceSection icon="AlertOctagon" title={t("trace.errors")}>
          <ul>{errors.map((line, index) => <li key={`${line.t}:${index}`}>{line.msg}</li>)}</ul>
        </TraceSection>
      )}

      <TraceSection
        icon="Gauge"
        title={t("trace.stats")}
        right={
          <Badge color="var(--ok)" bg="var(--ok-bg)" icon="Check">
            {stats.grounding}
          </Badge>
        }
      >
        <div style={s.statsRow}>
          <Stat label={t("trace.stat.duration")} val={formatSeconds(stats.duration_ms)} />
          <Stat label={t("trace.stat.tokens")} val={formatTokens(stats.tokens_in, stats.tokens_out)} />
          <Stat label={t("trace.stat.cost")} val={costLabel} />
          <Stat label={t("trace.stat.findings")} val={stats.findings} />
        </div>
      </TraceSection>

      <FindingsSection findings={findings} />

      {trace.skills_used && trace.skills_used.length > 0 && (
        <TraceSection icon="FileText" title={t("trace.skillsUsed")}>
          <ol aria-label={t("trace.skillsUsed")} style={{ listStyle: "decimal", paddingInlineStart: 24 }}>
            {trace.skills_used.map((skill) => (
              <li key={skill.id}>
                {skill.name} <Badge color="var(--text-secondary)" mono>v{skill.version}</Badge>
              </li>
            ))}
          </ol>
        </TraceSection>
      )}

      <TraceSection icon="FileText" title={t("trace.promptAssembly")} defaultOpen={false}>
        <PromptBlock label={t("trace.prompt.system")} text={trace.prompt_assembly.system} color={PROMPT_COLORS.system} />
        {trace.prompt_assembly.skills != null && (
          <PromptBlock label={t("trace.prompt.skills")} text={trace.prompt_assembly.skills} color={PROMPT_COLORS.skills} />
        )}
        {trace.prompt_assembly.memory != null && (
          <PromptBlock label={t("trace.prompt.memory")} text={trace.prompt_assembly.memory} color={PROMPT_COLORS.memory} />
        )}
        {trace.prompt_assembly.repo_map != null && (
          <PromptBlock label={t("trace.prompt.repoMap")} text={trace.prompt_assembly.repo_map} color={PROMPT_COLORS.repoMap} />
        )}
        {hasAttachedSpecs && specs != null ? (
          <PromptBlock label={t("trace.prompt.projectContext")} text={specs} color={PROMPT_COLORS.specs} metadata={contextTokens}>
            {projectContext && <ol aria-label={t("trace.context.documents")} style={{ margin: 0, padding: "8px 14px", listStyle: "none" }}>
              {projectContext.documents.map(({ path, tokens, estimated, content }) => (
                <li key={path}>
                  <details>
                    <summary style={{ cursor: "pointer", paddingBlock: 4, overflowWrap: "anywhere" }}>
                      <span className="mono">{path}</span>{" · "}{t(estimated ? "trace.context.estimatedTokens" : "trace.context.tokens", { count: tokens })}
                    </summary>
                    <pre className="mono" style={s.promptPre}>{content}</pre>
                  </details>
                </li>
              ))}
            </ol>}
          </PromptBlock>
        ) : specs != null && (
          <PromptBlock label={t("trace.prompt.specs")} text={specs} color={PROMPT_COLORS.specs} />
        )}
        {trace.prompt_assembly.callers != null && (
          <PromptBlock label={t("trace.prompt.callers")} text={trace.prompt_assembly.callers} color={PROMPT_COLORS.callers} />
        )}
        <PromptBlock label={t("trace.prompt.user")} text={trace.prompt_assembly.user} color={PROMPT_COLORS.user} />
      </TraceSection>

      <TraceSection
        icon="Wrench"
        title={t("trace.toolCalls")}
        right={<Badge color="var(--text-muted)">{trace.tool_calls.length}</Badge>}
      >
        {trace.tool_calls.length === 0 ? (
          <span style={s.noToolCalls}>{t("trace.noToolCalls")}</span>
        ) : (
          trace.tool_calls.map((tc, i) => <ToolCallRow key={i} tc={tc} />)
        )}
      </TraceSection>

      <TraceSection icon="Code" title={t("trace.rawOutput")} defaultOpen={false}>
        <pre className="mono" style={s.rawPre}>
          {trace.raw_output || "—"}
        </pre>
      </TraceSection>
    </>
  );
}

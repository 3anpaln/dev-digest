"use client";

import React from "react";
import { useTranslations } from "next-intl";
import { Tabs } from "@devdigest/ui";
import type { Agent, Provider } from "@devdigest/shared";
import { AttachmentSelector } from "@/components/project-context/AttachmentSelector";
import { EvalPanel } from "@/components/evals/EvalPanel";
import { ConfigTab } from "./_components/ConfigTab";
import { SkillsTab } from "./_components/SkillsTab";
import { TABS } from "./constants";
import { s } from "./styles";
import { AgentCiTab } from "@/components/ci/AgentCiTab";

type EditorProps = { agent: Agent; tab: string; onTab: (t: string) => void };

export function AgentEditor(props: EditorProps) {
  return <AgentPanels key={props.agent.id} {...props} />;
}

function AgentPanels({ agent, tab, onTab }: EditorProps) {
  const t = useTranslations("agents");
  const [visited, setVisited] = React.useState([tab]);
  const [modelDraft, setModelDraft] = React.useState<{ provider: Provider; model: string } | null>(null);
  const [skillDraft, setSkillDraft] = React.useState<string[] | null>(null);
  if (!visited.includes(tab)) setVisited([...visited, tab]);
  const { provider, model } = modelDraft ?? agent;
  const tabs = TABS.map((tb) => ({ key: tb.key, label: t(tb.labelKey), icon: tb.icon }));
  return (
    <div style={s.wrap}>
      <div style={s.tabsBar}>
        <Tabs tabs={tabs} value={tab} onChange={onTab} pad="0 24px" />
      </div>
      <div style={s.body}>
        {visited.includes("config") && (
          <div hidden={tab !== "config"}>
            <ConfigTab agent={agent} provider={provider} model={model} onModelChange={setModelDraft}
              onModelSaved={(saved) => setModelDraft((current) => current?.provider === saved.provider && current.model === saved.model ? null : current)} />
          </div>
        )}
        {visited.includes("skills") && (
          <div hidden={tab !== "skills"}>
            <SkillsTab agentId={agent.id} controlledDraft={{ skillIds: skillDraft, onChange: setSkillDraft }} />
          </div>
        )}
        {visited.includes("context") && (
          <div hidden={tab !== "context"}>
            <AttachmentSelector targetType="agent" targetId={agent.id} provider={provider} model={model} skillIds={skillDraft ?? undefined} />
          </div>
        )}
        {tab === "evals" && <EvalPanel owner={{ kind: "agent", id: agent.id }} />}
        {tab === "ci" && <AgentCiTab agent={agent} />}
      </div>
    </div>
  );
}

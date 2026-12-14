"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import type { L06Settings, L06SettingsView, Provider } from "@devdigest/shared";
import { Button, FormField, SearchableSelect, TextInput } from "@devdigest/ui";
import { EvalWorkspaceGate } from "@/components/evals/EvalDialog";
import { useEvalWorkspace } from "@/lib/hooks/evals";
import { useProviderModels } from "@/lib/hooks/agents";
import { useL06Settings, useSaveL06Settings } from "@/lib/hooks/l06";
import { toModelOptions } from "@/lib/model-label";
import { SectionTitle } from "./SectionTitle";
import styles from "./live-sensitivity.module.css";

const providers = [
  { value: "openrouter", label: "OpenRouter" },
  { value: "openai", label: "OpenAI" },
  { value: "anthropic", label: "Anthropic" },
] as const satisfies readonly { value: Provider; label: string }[];

function settingsDraft(settings: L06Settings) {
  return {
    provider: settings.model?.provider ?? "" as const,
    model: settings.model?.model ?? "",
    maxCostUsd: settings.maxCostUsd.toFixed(2),
    maxRequests: String(settings.maxRequests),
  };
}

export function LiveSensitivitySettings() {
  const t = useTranslations("l06");
  return <section className={styles.section}>
    <SectionTitle title={t("title")} body={t("settingsIntro")} />
    <EvalWorkspaceGate><SensitivitySettingsData /></EvalWorkspaceGate>
  </section>;
}

function SensitivitySettingsData() {
  const t = useTranslations("l06");
  const query = useL06Settings();
  const workspaceId = useEvalWorkspace().data?.workspaceId;
  return <>
    {query.isPending && <p role="status">{t("settingsLoading")}</p>}
    {query.isError && <p role="alert">{query.error.message}{" "}
      <Button type="button" size="sm" onClick={() => void query.refetch()}>{t("retry")}</Button>
    </p>}
    {query.data && <SensitivitySettingsForm key={workspaceId} view={query.data} />}
  </>;
}

function SensitivitySettingsForm({ view: { canEdit, settings } }: { view: L06SettingsView }) {
  const t = useTranslations("l06");
  const id = useId();
  const save = useSaveL06Settings();
  const [draft, setDraft] = useState<ReturnType<typeof settingsDraft> | null>(null);
  const values = draft ?? settingsDraft(settings);
  const { provider, model } = values;
  const models = useProviderModels(canEdit ? provider || undefined : undefined);
  const options = toModelOptions(models.data?.filter((item) => item.structuredOutput !== false));
  const maxCostUsd = Number(values.maxCostUsd);
  const maxRequests = Number(values.maxRequests);
  const costInCents = Math.round(maxCostUsd * 100);
  const validLimits = costInCents >= 1 && costInCents <= 100_000 && costInCents / 100 === maxCostUsd
    && Number.isInteger(maxRequests) && maxRequests >= 1 && maxRequests <= 100;

  if (!canEdit) return <>
    <p>{settings.model ? t("limits", {
      provider: settings.model.provider, model: settings.model.model,
      cost: `$${settings.maxCostUsd.toFixed(2)}`, requests: settings.maxRequests,
    }) : t("noModel")}</p>
    <p>{t("readOnly")}</p>
  </>;

  function change(patch: Partial<typeof values>) {
    save.reset();
    setDraft({ ...values, ...patch });
  }

  return <form onSubmit={(event) => {
    event.preventDefault();
    if (!provider || !model || !validLimits || save.isPending) return;
    save.mutate({ model: { provider, model }, maxCostUsd, maxRequests }, { onSuccess: () => setDraft(null) });
  }}>
    <fieldset className={styles.fields} disabled={save.isPending}>
      <FormField label={<span id={id + "-provider"}>{t("provider")}</span>}>
        <select className={styles.select} aria-labelledby={id + "-provider"} value={provider} required
          onChange={(event) => change({
            provider: providers.find(({ value }) => value === event.target.value)?.value ?? "", model: "",
          })}>
          <option value="">{t("chooseProvider")}</option>
          {providers.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      </FormField>
      <FormField label={t("model")}>
        <SearchableSelect key={provider} label={t("model")} value={model}
          placeholder={provider && models.isPending ? t("modelsLoading") : t("chooseModel")}
          options={options} onChange={(selection) => change({ model: selection })} />
        {models.isError && <p role="alert">{models.error.message}{" "}
          <Button type="button" size="sm" onClick={() => void models.refetch()}>{t("retry")}</Button>
        </p>}
        {models.isSuccess && options.length === 0 && <p>{t("noModels")}</p>}
      </FormField>
      <div className={styles.limits}>
        <FormField label={<span id={id + "-cost"}>{t("maxCost")}</span>}>
          <TextInput aria-labelledby={id + "-cost"} type="number" required min={0.01} max={1000} step={0.01}
            value={values.maxCostUsd} onChange={(maxCostUsd) => change({ maxCostUsd })} />
        </FormField>
        <FormField label={<span id={id + "-requests"}>{t("maxRequests")}</span>}>
          <TextInput aria-labelledby={id + "-requests"} type="number" required min={1} max={100} step={1}
            value={values.maxRequests} onChange={(maxRequests) => change({ maxRequests })} />
        </FormField>
      </div>
      <Button type="submit" kind="primary" loading={save.isPending} disabled={!model || !validLimits}>
        {t("save")}
      </Button>
    </fieldset>
    {save.isError && <p role="alert">{save.error.message}</p>}
    {save.isSuccess && <p role="status">{t("saved")}</p>}
  </form>;
}

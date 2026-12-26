import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { AgentPerformanceView } from "./_components/AgentPerformanceView";

export default async function AgentPerformancePage() {
  const t = await getTranslations("agentPerformance");
  return <AppShell crumb={[{ label: t("title") }]}><AgentPerformanceView /></AppShell>;
}

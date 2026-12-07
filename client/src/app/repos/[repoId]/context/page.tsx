import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { ProjectContextLibrary } from "./_components/ProjectContextLibrary";

export default async function ProjectContextPage({ params }: { params: Promise<{ repoId: string }> }) {
  const [{ repoId }, t] = await Promise.all([params, getTranslations("context")]);
  return (
    <AppShell crumb={[{ label: t("workspace") }, { label: t("title") }]}>
      <ProjectContextLibrary key={repoId} repoId={repoId} />
    </AppShell>
  );
}

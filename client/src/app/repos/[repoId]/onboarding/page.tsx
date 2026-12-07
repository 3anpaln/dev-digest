import { OnboardingView } from "./_components/OnboardingView";

export default async function OnboardingTourRoute({ params }: { params: Promise<{ repoId: string }> }) {
  const { repoId } = await params;
  return <OnboardingView key={repoId} repoId={repoId} />;
}

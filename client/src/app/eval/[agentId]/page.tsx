import { AgentEvalDashboard } from "./_components/AgentEvalDashboard";

export default async function AgentEvalPage({ params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  return <AgentEvalDashboard agentId={agentId} />;
}

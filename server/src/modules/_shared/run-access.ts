import { and, eq, isNull, or } from 'drizzle-orm';
import { agentRuns, pullRequests, repos, workspaceMembers } from '../../db/schema.js';

/** Use after left-joining the run's PR and repository. */
export function runWorkspaceScope(workspaceId: string) {
  return and(
    eq(agentRuns.workspaceId, workspaceId),
    or(isNull(agentRuns.prId), and(eq(pullRequests.workspaceId, workspaceId), eq(repos.workspaceId, workspaceId))),
  );
}

export function memberForRun(userId: string) {
  return and(eq(workspaceMembers.workspaceId, agentRuns.workspaceId), eq(workspaceMembers.userId, userId));
}

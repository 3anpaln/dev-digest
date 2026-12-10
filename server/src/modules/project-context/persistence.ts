import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import {
  agents, agentSkills, projectAgentContext, projectContextDrafts, projectSkillContext,
  pullRequests, repos, skills, workspaceMembers,
} from '../../db/schema.js';
import { visibleSkills } from '../skills/repository.js';
import type { ContextStore, DraftRecord, ProjectActor, ProjectScope, TargetType } from './ports.js';

export class ProjectContextPersistence implements ContextStore {
  constructor(private readonly db: Db) {}

  async project({ workspaceId, repoId }: ProjectScope) {
    const [row] = await this.db.select({ owner: repos.owner, name: repos.name, defaultBranch: repos.defaultBranch, clonePath: repos.clonePath })
      .from(repos).where(and(eq(repos.workspaceId, workspaceId), eq(repos.id, repoId)));
    return row;
  }

  async membership({ workspaceId, userId }: ProjectActor) {
    const [row] = await this.db.select({ role: workspaceMembers.role }).from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
    return row?.role;
  }

  async pullBase({ workspaceId, repoId }: ProjectScope, pullId: string) {
    const [row] = await this.db.select({ revision: pullRequests.baseSha }).from(pullRequests)
      .where(and(eq(pullRequests.workspaceId, workspaceId), eq(pullRequests.repoId, repoId), eq(pullRequests.id, pullId)));
    return row;
  }

  async agent({ workspaceId }: ProjectScope, agentId: string) {
    const [row] = await this.db.select({ provider: agents.provider, model: agents.model }).from(agents)
      .where(and(eq(agents.workspaceId, workspaceId), eq(agents.id, agentId)));
    return row;
  }

  async visibleSkills({ workspaceId }: ProjectScope, ids: readonly string[]) {
    if (ids.length === 0) return [];
    return this.db.select({ id: skills.id, enabled: skills.enabled }).from(skills)
      .where(and(visibleSkills(workspaceId), inArray(skills.id, ids)));
  }

  async selections({ workspaceId, repoId }: ProjectScope, agentId: string | undefined, requestedSkills?: readonly string[]) {
    return this.db.transaction(async (tx) => {
      const [agent] = agentId ? await tx.select({ paths: projectAgentContext.paths }).from(projectAgentContext)
        .where(and(eq(projectAgentContext.workspaceId, workspaceId), eq(projectAgentContext.repoId, repoId), eq(projectAgentContext.agentId, agentId))) : [];
      const skillIds = requestedSkills ?? (agentId ? (await tx.select({ id: agentSkills.skillId }).from(agentSkills)
        .innerJoin(agents, and(eq(agents.id, agentSkills.agentId), eq(agents.workspaceId, workspaceId)))
        .where(eq(agentSkills.agentId, agentId)).orderBy(asc(agentSkills.order), asc(agentSkills.skillId))).map(({ id }) => id) : []);
      const rows = skillIds.length ? await tx.select({ id: skills.id, enabled: skills.enabled, paths: projectSkillContext.paths })
        .from(skills).leftJoin(projectSkillContext, and(eq(projectSkillContext.skillId, skills.id),
          eq(projectSkillContext.workspaceId, workspaceId), eq(projectSkillContext.repoId, repoId)))
        .where(and(visibleSkills(workspaceId), inArray(skills.id, skillIds))) : [];
      const enabled = new Set(rows.filter((row) => row.enabled).map(({ id }) => id));
      return {
        agentPaths: agent?.paths ?? [],
        skillPaths: new Map(rows.map((row) => [row.id, row.paths ?? []])),
        enabledSkillIds: skillIds.filter((id) => enabled.has(id)),
      };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  }

  async saveSelection(scope: ProjectScope, type: TargetType, id: string, paths: string[]): Promise<void> {
    if (type === 'agent') {
      await this.db.insert(projectAgentContext).values({ ...scope, agentId: id, paths })
        .onConflictDoUpdate({ target: [projectAgentContext.workspaceId, projectAgentContext.repoId, projectAgentContext.agentId], set: { paths } });
    } else {
      await this.db.insert(projectSkillContext).values({ ...scope, skillId: id, paths })
        .onConflictDoUpdate({ target: [projectSkillContext.workspaceId, projectSkillContext.repoId, projectSkillContext.skillId], set: { paths } });
    }
  }

  agentAttachments({ workspaceId, repoId }: ProjectScope) {
    const direct = this.db.select({ id: agents.id, name: agents.name, paths: projectAgentContext.paths })
      .from(projectAgentContext)
      .innerJoin(agents, and(eq(agents.id, projectAgentContext.agentId), eq(agents.workspaceId, workspaceId)))
      .where(and(eq(projectAgentContext.workspaceId, workspaceId), eq(projectAgentContext.repoId, repoId)));
    const inherited = this.db.select({ id: agents.id, name: agents.name, paths: projectSkillContext.paths })
      .from(projectSkillContext)
      .innerJoin(skills, eq(skills.id, projectSkillContext.skillId))
      .innerJoin(agentSkills, eq(agentSkills.skillId, skills.id))
      .innerJoin(agents, and(eq(agents.id, agentSkills.agentId), eq(agents.workspaceId, workspaceId)))
      .where(and(eq(projectSkillContext.workspaceId, workspaceId), eq(projectSkillContext.repoId, repoId),
        eq(skills.enabled, true), visibleSkills(workspaceId)));
    return direct.unionAll(inherited);
  }

  async listDrafts(scope: ProjectScope, authorId: string) {
    return this.db.select().from(projectContextDrafts).where(this.draftScope(scope, authorId)).orderBy(asc(projectContextDrafts.path));
  }

  async draft(scope: ProjectScope, authorId: string, path: string) {
    const [row] = await this.db.select().from(projectContextDrafts)
      .where(and(this.draftScope(scope, authorId), eq(projectContextDrafts.path, path)));
    return row;
  }

  async saveDraft(scope: ProjectScope, authorId: string, record: Omit<DraftRecord, 'version'>, version: number | null) {
    const [row] = version === null
      ? await this.db.insert(projectContextDrafts).values({ ...scope, authorId, ...record }).onConflictDoNothing().returning()
      : await this.db.update(projectContextDrafts).set({ content: record.content, version: sql`${projectContextDrafts.version} + 1` })
        .where(and(this.draftScope(scope, authorId), eq(projectContextDrafts.path, record.path),
          eq(projectContextDrafts.version, version))).returning();
    return row;
  }

  private draftScope({ workspaceId, repoId }: ProjectScope, authorId: string) {
    return and(eq(projectContextDrafts.workspaceId, workspaceId), eq(projectContextDrafts.repoId, repoId), eq(projectContextDrafts.authorId, authorId));
  }
}

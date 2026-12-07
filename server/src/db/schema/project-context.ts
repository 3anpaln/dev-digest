import { foreignKey, index, integer, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { agents } from './agents';
import { users } from './core';
import { repos } from './repos';
import { skills } from './skills';

export const projectAgentContext = pgTable('project_agent_context', {
  workspaceId: uuid('workspace_id').notNull(),
  repoId: uuid('repo_id').notNull(),
  agentId: uuid('agent_id').notNull(),
  paths: text('paths').array().notNull(),
}, (t) => [
  primaryKey({ columns: [t.workspaceId, t.repoId, t.agentId] }),
  foreignKey({ name: 'project_agent_context_repo_fk', columns: [t.workspaceId, t.repoId], foreignColumns: [repos.workspaceId, repos.id] }).onDelete('cascade'),
  foreignKey({ name: 'project_agent_context_agent_fk', columns: [t.workspaceId, t.agentId], foreignColumns: [agents.workspaceId, agents.id] }).onDelete('cascade'),
  index('project_agent_context_agent_idx').on(t.workspaceId, t.agentId),
]);

export const projectSkillContext = pgTable('project_skill_context', {
  workspaceId: uuid('workspace_id').notNull(),
  repoId: uuid('repo_id').notNull(),
  skillId: uuid('skill_id').notNull().references(() => skills.id, { onDelete: 'cascade' }),
  paths: text('paths').array().notNull(),
}, (t) => [
  primaryKey({ columns: [t.workspaceId, t.repoId, t.skillId] }),
  foreignKey({ name: 'project_skill_context_repo_fk', columns: [t.workspaceId, t.repoId], foreignColumns: [repos.workspaceId, repos.id] }).onDelete('cascade'),
  index('project_skill_context_skill_idx').on(t.skillId),
]);

export const projectContextDrafts = pgTable('project_context_drafts', {
  workspaceId: uuid('workspace_id').notNull(),
  repoId: uuid('repo_id').notNull(),
  authorId: uuid('author_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  path: text('path').notNull(),
  content: text('content').notNull(),
  baseRevision: text('base_revision'),
  version: integer('version').notNull().default(1),
}, (t) => [
  primaryKey({ columns: [t.workspaceId, t.repoId, t.authorId, t.path] }),
  foreignKey({ name: 'project_context_drafts_repo_fk', columns: [t.workspaceId, t.repoId], foreignColumns: [repos.workspaceId, repos.id] }).onDelete('cascade'),
  index('project_context_drafts_author_idx').on(t.authorId),
]);

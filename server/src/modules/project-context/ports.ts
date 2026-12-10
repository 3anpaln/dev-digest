export interface ProjectScope {
  workspaceId: string;
  repoId: string;
}

export interface ProjectActor {
  workspaceId: string;
  userId: string;
}

export interface ProjectRepository {
  owner: string;
  name: string;
  defaultBranch: string;
  clonePath: string | null;
}

export type TargetType = 'agent' | 'skill';
export type ModelProvider = 'openai' | 'anthropic' | 'openrouter';

export interface DraftRecord {
  path: string;
  content: string;
  baseRevision: string | null;
  version: number;
}

export interface ContextStore {
  project(scope: ProjectScope): Promise<ProjectRepository | undefined>;
  membership(actor: ProjectActor): Promise<'owner' | 'member' | 'viewer' | undefined>;
  pullBase(scope: ProjectScope, pullId: string): Promise<{ revision: string | null } | undefined>;
  agent(scope: ProjectScope, agentId: string): Promise<{ provider: ModelProvider; model: string } | undefined>;
  visibleSkills(scope: ProjectScope, ids: readonly string[]): Promise<{ id: string; enabled: boolean }[]>;
  selections(scope: ProjectScope, agentId: string | undefined, skillIds?: readonly string[]): Promise<{
    agentPaths: string[];
    skillPaths: Map<string, string[]>;
    enabledSkillIds: string[];
  }>;
  saveSelection(scope: ProjectScope, type: TargetType, id: string, paths: string[]): Promise<void>;
  agentAttachments(scope: ProjectScope): Promise<{ id: string; name: string; paths: string[] }[]>;
  listDrafts(scope: ProjectScope, authorId: string): Promise<DraftRecord[]>;
  draft(scope: ProjectScope, authorId: string, path: string): Promise<DraftRecord | undefined>;
  saveDraft(scope: ProjectScope, authorId: string, record: Omit<DraftRecord, 'version'>, version: number | null): Promise<DraftRecord | undefined>;
}

export type DocumentRead =
  | { status: 'found'; content: string }
  | { status: 'too_large'; bytes: number }
  | { status: 'missing' | 'non_file' | 'unreadable' };

export interface ProjectContextGit {
  ready(project: ProjectRepository): boolean;
  defaultRevision(project: ProjectRepository): Promise<string>;
  listPaths(project: ProjectRepository, revision: string): Promise<string[]>;
  read(project: ProjectRepository, revision: string, path: string, limit: number): Promise<DocumentRead>;
}

export interface ContextTokenCounter {
  count(model: string | undefined, text: string): { tokens: number; estimated: boolean };
}

export interface AvailableModel {
  id: string;
  contextLength?: number | null;
  inputLimit?: number | null;
  maxOutputTokens?: number | null;
}

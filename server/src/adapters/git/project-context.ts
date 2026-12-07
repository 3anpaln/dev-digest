import type { GitClient, RepoRef } from '@devdigest/shared';
import { resolve } from 'node:path';
import type { DocumentRead, ProjectContextGit } from '../../modules/project-context/ports.js';

interface ProjectDocumentReader {
  readProjectDocumentAt(repo: RepoRef, commit: string, path: string, maxBytes: number): Promise<DocumentRead>;
}

export function projectContextGit(git: GitClient & Partial<ProjectDocumentReader>): ProjectContextGit {
  return {
    ready(project) {
      return project.clonePath !== null && resolve(project.clonePath) === resolve(git.clonePathFor(project));
    },
    defaultRevision: (project) => git.branchHead(project, project.defaultBranch),
    listPaths: (project, commit) => git.listTrackedSourcePaths(project, commit),
    async read(project, commit, path, limit) {
      if (git.readProjectDocumentAt) return git.readProjectDocumentAt(project, commit, path, limit);
      const content = await git.readSourceAt(project, commit, path, limit);
      if (content === null) return { status: 'missing' };
      const bytes = Buffer.byteLength(content, 'utf8');
      return bytes > limit ? { status: 'too_large', bytes } : { status: 'found', content };
    },
  };
}

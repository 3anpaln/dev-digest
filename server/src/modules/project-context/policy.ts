export const CATALOG_LIMIT = 5_000;
export const DOCUMENT_LIMIT = 256 * 1024;
export const MAX_CONTEXT_BYTES = 16 * 1024 * 1024;
export const MAX_PATH_LENGTH = 4_096;

export interface DocumentRoot {
  pattern: string;
  type: string;
}

const defaultRoots: readonly DocumentRoot[] = [
  { pattern: '**/specs/**/*.md', type: 'Specs' },
  { pattern: '**/docs/**/*.md', type: 'Docs' },
  { pattern: '**/insights/**/*.md', type: 'Insights' },
];

const invalidCharacters = /[\\\u0000-\u001f\u007f\ufffd]/u;

export function validDocumentPath(path: string): boolean {
  return path.endsWith('.md') && validRepositoryPath(path);
}

export function validRepositoryPath(path: string): boolean {
  return path.length <= MAX_PATH_LENGTH && !/^[a-z]:/i.test(path)
    && !invalidCharacters.test(path) && path.split('/').every((part) => part && part !== '.' && part !== '..');
}

export function validRevision(revision: string): boolean {
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision);
}

function literalSegment(segment: string): boolean {
  return !!segment && segment !== '.' && segment !== '..' && !/[{}*,!?\[\]:]/u.test(segment)
    && !invalidCharacters.test(segment);
}

function rootSegments(pattern: string): string[] {
  const parts = pattern.split('/');
  if (parts.pop() !== '*.md' || parts.length === 0 || parts.length > 32) {
    throw new Error('Project Context root patterns must end with /*.md.');
  }
  for (const part of parts) {
    const brace = /^\{(.+)\}$/u.exec(part);
    if (part !== '*' && part !== '**' && !literalSegment(part)
      && !brace?.[1]?.split(',').every(literalSegment)) {
      throw new Error('Project Context root patterns contain an unsupported directory segment.');
    }
  }
  return parts;
}

export function validRootPattern(pattern: string): boolean {
  try {
    rootSegments(pattern);
    return true;
  } catch {
    return false;
  }
}

/** Match slash-separated directories, including dot directories, in linear space. */
function matchesRoot(segments: readonly string[], directories: readonly string[]): boolean {
  let reachable = new Set([0]);
  for (const segment of segments) {
    if (reachable.size === 0) return false;
    if (segment === '**') {
      const first = Math.min(...reachable);
      reachable = new Set(Array.from({ length: directories.length - first + 1 }, (_, i) => first + i));
      continue;
    }
    const choices = segment.startsWith('{') ? segment.slice(1, -1).split(',') : [segment];
    reachable = new Set([...reachable].filter((i) => i < directories.length
      && (segment === '*' || choices.includes(directories[i]!))).map((i) => i + 1));
  }
  return reachable.has(directories.length);
}

export class DocumentPolicy {
  private readonly configuredRoots = new Map<string, readonly DocumentRoot[]>();
  private readonly compiled = new Map<readonly DocumentRoot[], { segments: string[]; type: string }[]>();

  constructor(configuredRoots: Readonly<Record<string, readonly DocumentRoot[]>> = {}) {
    for (const [project, roots] of Object.entries(configuredRoots)) this.configuredRoots.set(project.toLowerCase(), roots);
  }

  typeOf(project: string, path: string): string | undefined {
    if (!validDocumentPath(path)) return undefined;
    const roots = this.configuredRoots.get(project.toLowerCase()) ?? this.configuredRoots.get('*') ?? defaultRoots;
    let compiled = this.compiled.get(roots);
    if (!compiled) {
      compiled = roots.map(({ pattern, type }) => ({ segments: rootSegments(pattern), type }));
      this.compiled.set(roots, compiled);
    }
    const directories = path.split('/').slice(0, -1);
    return compiled.find(({ segments }) => matchesRoot(segments, directories))?.type;
  }

  discover(project: string, paths: readonly string[]) {
    const unique = new Map<string, string>();
    for (const path of paths) {
      if (unique.has(path)) continue;
      const type = this.typeOf(project, path);
      if (type) unique.set(path, type);
    }
    return {
      documents: [...unique.keys()].sort().slice(0, CATALOG_LIMIT).map((path) => ({ path, type: unique.get(path)! })),
      capped: unique.size >= CATALOG_LIMIT,
    };
  }
}

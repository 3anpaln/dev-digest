import { posix } from 'node:path';
import type { RepoRef } from '@devdigest/shared';
import type { IndexedTourSnapshot } from '../repo-intel/types.js';

const FILE_LIMIT = 24;
const FILE_BYTES = 16 * 1024;
const TOTAL_BYTES = 128 * 1024;
const MANIFEST = /(?:^|\/)(?:package\.json|pyproject\.toml|Cargo\.toml|go\.mod|Makefile|compose\.ya?ml)$/i;
const ORIENTATION = /(?:^|\/)(?:readme|contributing|getting[-_]started|quick[-_]?start|(?:local[-_])?development|install(?:ation)?|setup)(?:\.[^/]+)?$/i;
const SENSITIVE_PATH = /(?:^|\/)(?:\.env(?:[./]|$)|\.npmrc$|\.netrc$|\.git(?:\/|$|-credentials$)|\.ssh(?:\/|$)|\.aws(?:\/|$)|(?:secrets?|credentials?|id_(?:rsa|ecdsa|ed25519))(?:[./_-]|$))|\.(?:pem|key|pfx|p12|jks|keystore)$/i;
const EXCLUDED_DIR = /(?:^|\/)(?:node_modules|vendor|dist|build|coverage|\.next)(?:\/|$)/i;
const SECRET_VALUE = /-----BEGIN [^-\r\n]*PRIVATE KEY-----|\b(?:github_pat_|gh[pousr]_|sk-(?:proj-|ant-)?)[A-Za-z0-9_-]{12,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|(?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s/:]+:[^\s/@]+@/i;
const SECRET_ASSIGNMENT = /\b(?:[A-Z0-9]+_)*(?:password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret)\s*(?:=\s*["']?|:\s*["'])([a-z0-9_+/.-]{8,})/gi;

export function containsCredential(text: string) {
  if (SECRET_VALUE.test(text)) return true;
  return [...text.matchAll(SECRET_ASSIGNMENT)].some((match) =>
    !/^(?:process\.env\.|os\.environ\.|YOUR[_-]|REPLACE[_-]|EXAMPLE[_-]|PLACEHOLDER\b|change[-_]?me\b)/i.test(match[1]!));
}

export interface TourGit {
  listTourPaths(repo: RepoRef, revision: string, signal: AbortSignal): Promise<string[]>;
  readTourFile(repo: RepoRef, revision: string, path: string, maxBytes: number): Promise<{ status: string; content?: string }>;
}

interface EvidenceFile {
  id: string;
  path: string;
  source: string;
}

function allowedPath(path: string) {
  return path.length <= 512 && !/^[a-z]:|[\\\u0000-\u001f\u007f\ufffd]/i.test(path)
    && path.split('/').every((part) => !!part && part !== '.' && part !== '..')
    && !SENSITIVE_PATH.test(path) && !EXCLUDED_DIR.test(path) && !containsCredential(path);
}

function documentedCommands(file: EvidenceFile) {
  if (!ORIENTATION.test(file.path) && !/\.md$/i.test(file.path)) return [];
  const commands: Array<{ file: string; command: string }> = [];
  const fence = /^ {0,3}`{3,}(?:bash|sh|shell|zsh|console|powershell|pwsh|cmd)\s*\r?\n([\s\S]*?)^ {0,3}`{3,}[ \t]*\r?$/gim;
  for (const match of file.source.matchAll(fence)) {
    for (const line of match[1]!.split(/\r?\n/)) {
      const command = line.replace(/^(\s*)\$ /, '$1');
      if (!/^(?:pnpm|npm|npx|yarn|bun|node|python3?|pip3?|uv|docker(?:-compose)?|make|cargo|go|dotnet|curl|cd|cp|copy(?:-item)?|git|bash|sh|\.\/[^\s]+)(?:\s|$)/i.test(command.trimStart())) continue;
      if (command.length <= 512 && !command.trimEnd().endsWith('\\')) commands.push({ file: file.id, command });
    }
  }
  return commands;
}

function resolvesRelativeImport(from: string, to: string, specifier: string) {
  if (!/^\.\.?\//.test(specifier)) return false;
  const resolved = posix.join(posix.dirname(from), specifier);
  if (resolved === to) return true;
  const extension = posix.extname(resolved);
  const stem = to.replace(/\.[cm]?[jt]sx?$/, '');
  if (!extension) return resolved === stem || resolved === stem.replace(/\/index$/, '');
  return /^\.[cm]?jsx?$/.test(extension) && /\.[cm]?tsx?$/.test(posix.extname(to)) &&
    resolved.slice(0, -extension.length) === stem;
}

export async function collectEvidence(
  git: TourGit, repo: RepoRef, revision: string, snapshot: IndexedTourSnapshot, signal: AbortSignal,
  runtimeImports: (path: string, source: string) => string[],
) {
  const tracked = (await git.listTourPaths(repo, revision, signal)).filter(allowedPath);
  const paths = new Set(tracked);
  const docs = tracked.filter((path) => ORIENTATION.test(path) || MANIFEST.test(path))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  const selected = [...new Set([...docs.slice(0, 10), ...snapshot.paths.filter((path) => paths.has(path)), ...docs])];
  const files: EvidenceFile[] = [];
  let remaining = TOTAL_BYTES;
  for (const path of selected.slice(0, FILE_LIMIT)) {
    signal.throwIfAborted();
    if (!remaining) break;
    const limit = Math.min(FILE_BYTES, remaining);
    const result = await git.readTourFile(repo, revision, path, limit);
    if (result.status !== 'found' || !result.content) continue;
    const bytes = Buffer.byteLength(result.content);
    if (bytes > limit) continue;
    remaining -= bytes;
    if (containsCredential(result.content)) continue;
    files.push({ id: `f${files.length + 1}`, path, source: result.content });
  }

  const byPath = new Map(files.map((file) => [file.path, file]));
  const imports = new Map(files.map((file) => [file.path, runtimeImports(file.path, file.source)]));
  const edges = snapshot.edges.flatMap(({ fromFile, toFile }) => {
    const from = byPath.get(fromFile);
    const to = byPath.get(toFile);
    return from && to && imports.get(fromFile)?.some((specifier) => resolvesRelativeImport(fromFile, toFile, specifier))
      ? [{ from: from.id, to: to.id }] : [];
  });
  return { files, edges };
}

export function promptEvidence(evidence: Awaited<ReturnType<typeof collectEvidence>>) {
  // Reserve room for the provider's instructions and JSON response schema.
  const SOURCE_BUDGET = 16 * 1024;
  const files: EvidenceFile[] = [];
  let usedBytes = 2; // JSON array brackets
  for (const file of evidence.files) {
    // Preserve complete lines and avoid splitting a Unicode character.
    const lines = file.source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const framing = Buffer.byteLength(JSON.stringify({ ...file, source: '' })) + Number(files.length > 0);
    let escapedBytes = 0;
    let sourceBytes = 0;
    let source = '';
    for (const line of lines) {
      // Escaping is additive across complete lines. The framing includes the string quotes.
      const lineBytes = Buffer.byteLength(JSON.stringify(line)) - 2;
      if (usedBytes + framing + escapedBytes + lineBytes > SOURCE_BUDGET) break;
      escapedBytes += lineBytes;
      sourceBytes += Buffer.byteLength(line);
      source += line;
      if (sourceBytes >= 2_048) break;
    }
    if (source) {
      files.push({ ...file, source });
      usedBytes += framing + escapedBytes;
    }
  }
  const ids = new Set(files.map(({ id }) => id));
  const edges = evidence.edges.filter(({ from, to }) => ids.has(from) && ids.has(to)).slice(0, 16);
  const commands = evidence.files.filter(({ id }) => ids.has(id)).flatMap(documentedCommands).slice(0, 12)
    .map((entry, index) => ({ ...entry, id: `c${index + 1}` }));
  return { files, edges, commands };
}

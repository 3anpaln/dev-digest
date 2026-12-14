import type { UnifiedDiff, DiffHunk } from '@devdigest/shared';

const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/;
const gitMetadata = /^(?:index |old mode |new mode |new file mode |deleted file mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to |Binary files )/;

function filePath(header: string, prefix: 'a/' | 'b/') {
  let path = header.slice(4).split('\t', 1)[0] ?? '';
  if (path.startsWith('"') && path.endsWith('"')) {
    const chunks = [...path.slice(1, -1).matchAll(/\\([0-7]{3}|.)|([^\\]+)/g)];
    path = Buffer.concat(chunks.map(([, escaped, ordinary]) => {
      if (ordinary !== undefined) return Buffer.from(ordinary);
      if (escaped!.length === 3) return Buffer.from([Number.parseInt(escaped!, 8)]);
      return Buffer.from(({ t: '\t', r: '\r', n: '\n' } as Record<string, string>)[escaped!] ?? escaped!);
    })).toString('utf8');
  }
  return path.startsWith(prefix) ? path.slice(2) : path;
}

function boundedRange(start: number, length: number) {
  return Number.isSafeInteger(start) && Number.isSafeInteger(length) &&
    start >= (length ? 1 : 0) && start + Math.max(0, length - 1) <= 2147483647;
}

function relativePath(path: string) {
  return path === '/dev/null' || (!/[\\:\x00-\x1f\x7f]/.test(path) &&
    path.split('/').every((segment) => segment && segment !== '.' && segment !== '..'));
}

/**
 * Minimal unified-diff parser. Extracts per-file hunks and the set of new-side
 * line numbers each hunk covers — exactly what the citation-grounding gate
 * needs (file:line must intersect a real hunk).
 *
 * Handles standard `git diff` output:
 *   diff --git a/path b/path
 *   --- a/path
 *   +++ b/path
 *   @@ -oldStart,oldLines +newStart,newLines @@
 */
export function parseUnifiedDiff(raw: string, strict = false): UnifiedDiff {
  const files: UnifiedDiff['files'] = [];
  const lines = (raw.endsWith('\n') ? raw.slice(0, -1) : raw).split('\n');

  let current: UnifiedDiff['files'][number] | null = null;
  let hunk: DiffHunk | null = null;
  let oldPath: string | undefined;
  let oldRemaining = 0;
  let newRemaining = 0;
  let markerAllowed = false;
  let fileStart = 0;
  let offset = 0;

  const invalid = () => {
    if (strict) throw new Error('Provide a unified diff with valid file hunks.');
  };

  const flushHunk = () => {
    if (hunk && (oldRemaining !== 0 || newRemaining !== 0)) invalid();
    if (current && hunk) current.hunks.push(hunk);
    hunk = null;
    markerAllowed = false;
  };
  const flushFile = (end: number) => {
    flushHunk();
    if (oldPath !== undefined) invalid();
    if (current) {
      current.rawRange = [fileStart, end];
      files.push(current);
    }
    current = null;
    oldPath = undefined;
  };

  for (const rawLine of lines) {
    const lineStart = offset;
    offset += rawLine.length + 1;
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (hunk && line === '\\ No newline at end of file') {
      if (!markerAllowed) invalid();
      markerAllowed = false;
      continue;
    }
    if (current && hunk && (oldRemaining > 0 || newRemaining > 0)) {
      const sign = line[0];
      if ((sign === '+' && newRemaining > 0) || (sign === '-' && oldRemaining > 0) ||
          (sign === ' ' && oldRemaining > 0 && newRemaining > 0)) {
        if (sign !== '-') {
          hunk.newLineNumbers.push(hunk.newStart + hunk.newLines - newRemaining);
          newRemaining--;
        }
        if (sign !== '+') oldRemaining--;
        if (sign === '+') current.additions++;
        if (sign === '-') current.deletions++;
        markerAllowed = true;
        continue;
      }
      invalid();
    }
    if (line.startsWith('diff --git ')) {
      flushFile(lineStart);
      fileStart = lineStart;
      current = { path: '', additions: 0, deletions: 0, hunks: [] };
      continue;
    }
    if (line.startsWith('--- ')) {
      if (oldPath !== undefined) invalid();
      if (current?.path) flushFile(lineStart);
      if (!current) fileStart = lineStart;
      oldPath = filePath(line, 'a/');
      if (!relativePath(oldPath)) invalid();
      continue;
    }
    if (line.startsWith('+++ ')) {
      if (current?.path || !oldPath) invalid();
      if (!current) current = { path: '', additions: 0, deletions: 0, hunks: [] };
      const path = filePath(line, 'b/');
      if (!relativePath(path)) invalid();
      current.path = path === '/dev/null' ? oldPath ?? '' : path;
      oldPath = undefined;
      if (!current.path || current.path === '/dev/null') invalid();
      continue;
    }
    const hh = line.match(hunkHeader);
    if (hh) {
      flushHunk();
      const oldStart = Number(hh[1]), oldLines = Number(hh[2] ?? 1);
      const newStart = Number(hh[3]), newLines = Number(hh[4] ?? 1);
      if (!current?.path || !boundedRange(oldStart, oldLines) || !boundedRange(newStart, newLines) ||
          oldLines + newLines === 0) {
        invalid();
        continue;
      }
      hunk = {
        file: current.path, header: line.trimEnd(),
        oldStart, oldLines, newStart, newLines, newLineNumbers: [],
      };
      oldRemaining = oldLines;
      newRemaining = newLines;
      continue;
    }
    if (line && (hunk || !current || !gitMetadata.test(line))) invalid();
  }
  flushFile(raw.length);

  return { raw, files: files.filter((f) => f.path) };
}

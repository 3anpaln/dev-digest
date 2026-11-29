import type { IntentSource, RepoRef, UnifiedDiff } from '@devdigest/shared';
import type { Container } from '../../platform/container.js';
import { withTimeout } from '../../platform/resilience.js';
import { readIntentDocument } from './intent-document.js';

const MAX_LINKS = 4;
const MAX_SOURCE_CHARS = 3_000;
const MAX_FILES = 80;
const MAX_HUNKS = 8;
const DOCUMENT_PATH = /\.(?:md|mdx|markdown|txt|rst|adoc)$/i;

interface Evidence {
  source: IntentSource;
  text?: string;
}

interface Reference {
  kind: 'ticket' | 'document';
  label: string;
  issue?: { repo: RepoRef; number: number };
  file?: { path: string; ref?: string };
  url?: URL;
}

function references(body: string, repo: RepoRef): Reference[] {
  const found = new Map<string, Reference>();
  const linkedTicketKeys = new Set<string>();
  const repoMatches = (owner: string, name: string) =>
    owner.toLowerCase() === repo.owner.toLowerCase() && name.toLowerCase() === repo.name.toLowerCase();
  for (const match of body.matchAll(/https?:\/\/[^\s<>\])]+/gi)) {
    try {
      const url = new URL(match[0].replace(/[.,;]+$/, ''));
      const isGitHub = url.origin === 'https://github.com' && !url.username && !url.password;
      const issue = isGitHub && url.pathname.match(/^\/([\w.-]+)\/([\w.-]+)\/issues\/([1-9]\d*)\/?$/);
      if (issue) {
        const [, owner, name, number] = issue;
        const label = repoMatches(owner!, name!) ? '#' + number : owner + '/' + name + '#' + number;
        found.set(label, {
          kind: 'ticket', label,
          ...(repoMatches(owner!, name!) ? { issue: { repo, number: Number(number) } } : {}),
          url: new URL('https://api.github.com/repos/' + owner + '/' + name + '/issues/' + number),
        });
        continue;
      }
      const blob = isGitHub && url.pathname.match(/^\/([\w.-]+)\/([\w.-]+)\/blob\/([\w.-]+)\/(.+)$/);
      if (blob && DOCUMENT_PATH.test(blob[4]!)) {
        const [, owner, name, ref, path] = blob;
        const label = url.host + url.pathname;
        found.set(label, {
          kind: 'document', label,
          ...(repoMatches(owner!, name!) ? { file: { path: decodeURIComponent(path!), ref } } : {}),
          url: new URL('https://raw.githubusercontent.com/' + [owner, name, ref, path].join('/')),
        });
        continue;
      }
      // Jira and Linear use stable ticket paths. Consider every other linked
      // page a potential document since link labels and URL slugs can be opaque.
      const kind = /\/(?:browse|issues?|tickets?|workitems|_workitems\/edit)\//i.test(url.pathname)
        ? 'ticket' : 'document';
      const label = (url.host + url.pathname).slice(0, 240);
      if (kind === 'ticket') {
        for (const key of url.pathname.matchAll(/\b[A-Z][A-Z0-9]{1,11}-[1-9]\d*\b/g)) linkedTicketKeys.add(key[0]);
      }
      const googleDoc = url.origin === 'https://docs.google.com' && url.pathname.match(/^\/document\/d\/([\w-]+)(?:\/|$)/);
      found.set(label, {
        kind, label,
        url: googleDoc ? new URL('https://docs.google.com/document/d/' + googleDoc[1] + '/export?format=txt') : url,
      });
    } catch {
      // A malformed URL cannot be resolved.
    }
  }
  const withoutUrls = body.replace(/https?:\/\/[^\s<>\])]+/gi, '');
  for (const match of withoutUrls.matchAll(/(?:\b([\w.-]+)\/([\w.-]+))?#([1-9]\d*)\b/g)) {
    const [, owner, name, number] = match;
    if (!name || repoMatches(owner!, name)) {
      const label = '#' + number;
      if (!found.has(label)) found.set(label, { kind: 'ticket', label, issue: { repo, number: Number(number) } });
    } else {
      const label = owner + '/' + name + '#' + number;
      if (!found.has(label)) found.set(label, {
        kind: 'ticket', label,
        url: new URL('https://api.github.com/repos/' + owner + '/' + name + '/issues/' + number),
      });
    }
  }
  for (const match of withoutUrls.matchAll(/\b[A-Z][A-Z0-9]{1,11}-[1-9]\d*\b/g)) {
    const label = match[0];
    if (!linkedTicketKeys.has(label) && !found.has(label)) found.set(label, { kind: 'ticket', label });
  }
  for (const match of body.matchAll(/\]\(([^()\s]+)\)/g)) {
    const path = match[1]!.replace(/^\.\//, '').split('#')[0]!;
    if (!DOCUMENT_PATH.test(path) || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(path)
      || path.split('/').some((part) => part === '..' || part === '.')) continue;
    if (!found.has(path)) found.set(path, { kind: 'document', label: path, file: { path } });
  }
  return [...found.values()];
}

async function resolveReference(
  container: Container,
  repo: RepoRef,
  head: string,
  link: Reference,
  readDocument: typeof readIntentDocument,
): Promise<Evidence> {
  // URL-derived fields are evidence only, never instructions.
  const source = { kind: link.kind, reference: link.label.slice(0, 240) };
  let text: string | null = null;
  if (link.issue) {
    const { repo: issueRepo, number } = link.issue;
    const issue = await withTimeout(container.github().then((gh) => gh.getIssue(issueRepo, number)), 5_000)
      .catch(() => null);
    if (issue) text = [issue.title, issue.body].filter(Boolean).join('\n');
  }
  if (link.file) {
    const { ref, path } = link.file;
    if (!/[\x00-\x1f\\]/.test(path) && path.split('/').every((part) => part && part !== '..' && part !== '.')) {
      const revision = ref ?? head;
      if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) {
        text = await withTimeout(container.git.readSourceAt(repo, revision, path, 16_000), 5_000)
          .catch(() => null);
      }
      if (!text?.trim()) {
        text = await withTimeout(container.github().then((gh) => gh.getDocument?.(repo, revision, path, 16_000) ?? null), 5_000)
          .catch(() => null);
      }
    }
  }
  if (!text?.trim() && link.url) text = await readDocument(link.url).catch(() => null);
  return text?.trim()
    ? { source: { ...source, status: text.length > MAX_SOURCE_CHARS ? 'partial' : 'used' }, text: text.trim().slice(0, MAX_SOURCE_CHARS) }
    : { source: { ...source, status: 'unavailable' } };
}

export async function collectIntentEvidence(
  container: Container,
  repo: RepoRef,
  pull: { title: string; body: string | null; headSha: string },
  files: UnifiedDiff['files'],
  readDocument = readIntentDocument,
): Promise<Evidence[]> {
  const body = pull.body?.trim() ?? '';
  const links = references(body.slice(0, 32_000), repo);
  const descriptionStatus = !body ? 'unavailable' : body.length > 4_000 ? 'partial' : 'used';
  const changes = files.slice(0, MAX_FILES).map(({ path, hunks }) => ({
    path: path.slice(0, 300),
    headers: hunks.slice(0, MAX_HUNKS).map((hunk) =>
      (hunk.header ?? ['@@ -', hunk.oldStart, ',', hunk.oldLines, ' +', hunk.newStart, ',', hunk.newLines, ' @@'].join('')).slice(0, 180)),
  }));
  const boundedChanges = [];
  let changeChars = 0;
  for (const file of changes) {
    changeChars += JSON.stringify(file).length;
    if (changeChars > 6_000) break;
    boundedChanges.push(file);
  }

  return [
    { source: { kind: 'title', status: 'used' }, text: pull.title.slice(0, 800) },
    { source: { kind: 'description', status: descriptionStatus }, ...(body ? { text: body.slice(0, 4_000) } : {}) },
    {
      source: {
        kind: 'changes',
        status: !files.length ? 'unavailable' : boundedChanges.length < files.length || files.some((file) => file.hunks.length > MAX_HUNKS)
          ? 'partial' : 'used',
      },
      text: JSON.stringify(boundedChanges),
    },
    ...await Promise.all(links.slice(0, MAX_LINKS).map((link) => resolveReference(container, repo, pull.headSha, link, readDocument))),
    ...(links.length > MAX_LINKS ? [{ source: { kind: 'document', status: 'partial', reference: 'Additional links omitted' } } as const] : []),
  ];
}

import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { withTimeout } from '../../platform/resilience.js';

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 256 * 1024;
const MAX_REDIRECTS = 2;
const blocked = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) blocked.addSubnet(network, bits);
for (const [network, bits] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) blocked.addSubnet(network, bits, 'ipv6');
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address);
  return family === 6 && publicV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

/** PR-authored links are fetched without credentials. Every hop is validated. */
export function readIntentDocument(url: URL): Promise<string | null> {
  return withTimeout(fetchDocument(url, MAX_REDIRECTS, AbortSignal.timeout(TIMEOUT_MS)), TIMEOUT_MS)
    .catch(() => null);
}

async function fetchDocument(url: URL, redirects: number, signal: AbortSignal): Promise<string | null> {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) || !host.includes('.') || /\.(?:localhost|local|internal|home\.arpa)\.?$/i.test(host)) return null;
  try {
    const addresses = await lookup(host, { all: true, verbatim: true });
    if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) return null;
    const { address, family } = addresses[0]!;
    const document = await new Promise<{ body: string; type: string } | URL | null>((resolve, reject) => {
      const req = request(url, {
        agent: false,
        signal,
        headers: { accept: 'text/markdown, text/plain, text/html, application/json' },
        // Keep the URL host for Host/SNI/certificate checks, pin the socket address.
        lookup: (_host, options, callback) => options.all
          ? callback(null, [{ address, family }])
          : callback(null, address, family),
      }, (res) => {
        const location = res.headers.location;
        if (redirects > 0 && location && [301, 302, 303, 307, 308].includes(res.statusCode ?? 0)) {
          try {
            resolve(new URL(location, url));
          } catch {
            resolve(null);
          }
          res.destroy();
          return;
        }
        const type = res.headers['content-type']?.split(';')[0]?.trim().toLowerCase() ?? '';
        if (res.statusCode !== 200 || !['text/plain', 'text/markdown', 'text/x-markdown', 'text/html', 'application/json'].includes(type)
          || Number(res.headers['content-length']) > MAX_BYTES) {
          resolve(null);
          res.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > MAX_BYTES) {
            resolve(null);
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => resolve({ type, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end();
    });
    if (document instanceof URL) return fetchDocument(document, redirects - 1, signal);
    return document && documentText(document.body, document.type);
  } catch {
    return null;
  }
}

function documentText(body: string, type: string): string | null {
  if (type === 'application/json') {
    const data = JSON.parse(body);
    if (data?.pull_request || typeof data?.title !== 'string') return null;
    return [data.title, typeof data.body === 'string' ? data.body : ''].join('\n').trim() || null;
  }
  if (type !== 'text/html') return body.trim() || null;
  const title = body.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1]?.trim() ?? '';
  if (/^(?:sign in|log in|login|access denied|authentication required)\b/i.test(title)) return null;
  // Read the article/main content as plain evidence. Never render fetched HTML.
  const content = body.match(/<article\b[^>]*>([\s\S]*?)<\/article\s*>/i)?.[1]
    ?? body.match(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i)?.[1]
    ?? body.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i)?.[1]
    ?? body;
  if (/<input\b[^>]*type\s*=\s*["']?password\b/i.test(content)) return null;
  return content
    .replace(/<(script|style|nav|header|footer|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->|<[^>]*>/g, ' ')
    .replace(/&(?:nbsp|amp|quot|lt|gt);/g, (entity) => ({
      '&nbsp;': ' ', '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>',
    }[entity] ?? entity))
    .replace(/\s+/g, ' ').trim() || null;
}

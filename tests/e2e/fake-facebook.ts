import { execFileSync } from 'node:child_process';
import { createReadStream, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { cdnUrl, feedDocument, liveResponse, reelResponse, storyResponse, watchDocument } from '../fixtures/facebook';

/** Media URLs in the fake pages; Chrome resolves *.fbcdn.net to the fake server. */
export const FAKE_CDN = 'https://video-lhr8-1.xx.fbcdn.net';
const SITE = resolve('tests/e2e/site');

export interface FakeFacebook {
  server: Server;
  port: number;
  /** Chrome flags that send www.facebook.com and *.fbcdn.net to this server. */
  chromeArgs: string[];
  /** Paths requested from the fake CDN. */
  cdnRequests: string[];
}

/** A throwaway self-signed certificate (Chrome runs with --ignore-certificate-errors in tests). */
function certificate(): { key: Buffer; cert: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), 'metaextract-cert-'));
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=www.facebook.com',
    '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'),
  ], { stdio: 'ignore' });
  return { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) };
}

/** JSON safe inside a <script> tag. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/<\//g, '<\\/');
}

function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
}

const PAGES: Record<string, string> = {
  // The feed: video data in the initial HTML, and a player fetching byte
  // ranges of the DASH files the way Facebook's does.
  '/': page(
    '(3) Facebook',
    `<script type="application/json" data-content-len="1" data-sjs>${scriptJson(feedDocument(FAKE_CDN))}</script>
     <div role="feed">Feed</div>
     <script>fetch(${JSON.stringify(`${cdnUrl(FAKE_CDN, 'stream-0.mp4')}&bytestart=0&byteend=999`)}, { mode: 'no-cors' });</script>`,
  ),
  // A reel: its data arrives later, through an XHR to /api/graphql/.
  '/reel/9002': page(
    'Reel | Facebook',
    `<script>const x = new XMLHttpRequest(); x.open('POST', '/api/graphql/'); x.send('doc_id=reel');</script>`,
  ),
  // Stories: data through fetch().
  '/stories/100': page(
    'Stories | Facebook',
    `<script>fetch('/api/graphql/', { method: 'POST', body: 'doc_id=story' }).then((r) => r.text());</script>`,
  ),
  // Watch: stream qualities only in AV1, single files in H.264.
  '/watch/': page(
    'Watch | Facebook',
    `<script type="application/json" data-content-len="1" data-sjs>${scriptJson(watchDocument(FAKE_CDN))}</script>`,
  ),
  '/live': page(
    'Live | Facebook',
    `<script>const x = new XMLHttpRequest(); x.open('POST', '/api/graphql/'); x.send('doc_id=live');</script>`,
  ),
};

const GRAPHQL: Record<string, () => string> = {
  reel: () => reelResponse(FAKE_CDN),
  story: () => storyResponse(FAKE_CDN),
  live: () => liveResponse(FAKE_CDN),
};

/** Fake CDN paths map by file name onto the test fixtures. */
function cdnFile(path: string): string {
  const name = basename(path);
  return name === 'sample.mp4' || name === 'fragmented.mp4' ? join(SITE, 'media', name) : join(SITE, 'streams', 'mix', name);
}

export async function startFakeFacebook(): Promise<FakeFacebook> {
  const cdnRequests: string[] = [];
  const server = createServer(certificate(), (req, res) => {
    const url = new URL(req.url!, `https://${req.headers.host}`);
    if (url.hostname.endsWith('.fbcdn.net')) {
      cdnRequests.push(`${url.pathname}${url.search}`);
      const file = cdnFile(url.pathname);
      let size: number;
      try {
        size = statSync(file).size;
      } catch {
        res.writeHead(404).end();
        return;
      }
      const headers = { 'content-type': 'video/mp4', 'access-control-allow-origin': '*', 'accept-ranges': 'bytes' };
      // Byte ranges in the query, as Facebook's player asks for them, or in a Range header.
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
        createReadStream(file, { start, end }).pipe(res);
        return;
      }
      const start = Number(url.searchParams.get('bytestart') ?? 0);
      const end = Math.min(Number(url.searchParams.get('byteend') ?? size - 1), size - 1);
      res.writeHead(200, { ...headers, 'content-length': end - start + 1 });
      createReadStream(file, { start, end }).pipe(res);
      return;
    }
    if (url.pathname === '/api/graphql/' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const respond = GRAPHQL[new URLSearchParams(body).get('doc_id') ?? ''];
        res.writeHead(respond ? 200 : 400, { 'content-type': 'text/html; charset=utf-8' }); // as Facebook does
        res.end(respond?.() ?? '');
      });
      return;
    }
    const html = PAGES[url.pathname];
    res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html ?? '');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    server,
    port,
    cdnRequests,
    chromeArgs: [
      `--host-resolver-rules=MAP www.facebook.com 127.0.0.1:${port},MAP *.fbcdn.net 127.0.0.1:${port}`,
      '--ignore-certificate-errors',
      // Chromium follows HTTPS_PROXY where one is set (some CI and sandboxes),
      // which would bypass the resolver rules; tests never need the internet.
      '--no-proxy-server',
    ],
  };
}

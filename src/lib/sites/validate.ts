import { isHttpUrl } from '../classify';
import { adapterNamed } from './registry';
import { emptyStats, type ExtractStats, type Position, type SiteVideo } from './types';

/**
 * Site reports come from the page world, which the page controls (anyone
 * can post on the channel). Keep only well-formed fields within bounds.
 */
const LIMITS = { videos: 50, manifests: 3, manifestBytes: 2_000_000, urls: 5, files: 6, url: 8192 };

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.slice(0, max) : undefined;
}

function url(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= LIMITS.url && isHttpUrl(value) ? value : undefined;
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1e7 ? value : undefined;
}

function list<T>(value: unknown, max: number, read: (item: unknown) => T | undefined): T[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, max)
    .map(read)
    .filter((item): item is T => item !== undefined);
}

function position(value: unknown): Position | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { index, count } = value as Record<string, unknown>;
  if (typeof index !== 'number' || typeof count !== 'number') return undefined;
  const valid = Number.isInteger(index) && Number.isInteger(count) && index >= 1 && index <= count && count <= 100;
  return valid ? { index, count } : undefined;
}

export function validateSiteVideos(items: unknown): SiteVideo[] {
  return list(items, LIMITS.videos, (item): SiteVideo | undefined => {
    if (!item || typeof item !== 'object') return undefined;
    const v = item as Record<string, unknown>;
    const id = text(v.id, 100);
    const adapter = adapterNamed(v.site);
    if (!adapter || !id) return undefined;
    const published = text(v.publishedAt, 40);
    const postUrl = url(v.postUrl);
    const video: SiteVideo = {
      site: adapter.name,
      id,
      kind: v.kind === 'reel' || v.kind === 'story' ? v.kind : 'video',
      dashManifests: list(v.dashManifests, LIMITS.manifests, (m) =>
        typeof m === 'string' && m.length <= LIMITS.manifestBytes && m.includes('<MPD') ? m : undefined,
      ),
      dashUrls: list(v.dashUrls, LIMITS.urls, url),
      hlsUrls: list(v.hlsUrls, LIMITS.urls, url),
      files: list(v.files, LIMITS.files, (f) => {
        const file = f as Record<string, unknown> | null;
        const fileUrl = url(file?.url);
        return fileUrl ? { url: fileUrl, quality: text(file?.quality, 20) ?? 'SD' } : undefined;
      }),
      live: v.live === true || undefined,
      title: text(v.title, 300),
      author: text(v.author, 200),
      caption: text(v.caption, 2000),
      publishedAt: published && !Number.isNaN(Date.parse(published)) ? new Date(published).toISOString() : undefined,
      // Post links must point at the site the video came from.
      postUrl: postUrl && postUrl.startsWith('https://') && adapter.host.test(new URL(postUrl).hostname) ? postUrl : undefined,
      duration: positive(v.duration),
      width: positive(v.width),
      height: positive(v.height),
      position: position(v.position),
    };
    const playable = video.dashManifests.length + video.dashUrls.length + video.hlsUrls.length + video.files.length;
    return playable > 0 ? video : undefined;
  });
}

export function validateStats(value: unknown): ExtractStats {
  const stats = emptyStats();
  if (!value || typeof value !== 'object') return stats;
  const s = value as Record<string, unknown>;
  const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0);
  if (s.documents && typeof s.documents === 'object') {
    for (const [source, n] of Object.entries(s.documents).slice(0, 10)) stats.documents[source.slice(0, 20)] = count(n);
  }
  stats.parseErrors = count(s.parseErrors);
  stats.videoNodes = count(s.videoNodes);
  stats.withDash = count(s.withDash);
  stats.withFiles = count(s.withFiles);
  stats.withHls = count(s.withHls);
  stats.live = count(s.live);
  stats.paths = list(s.paths, 20, (p) => (typeof p === 'string' ? p.slice(0, 300) : undefined));
  return stats;
}

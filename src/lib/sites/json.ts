import type { ExtractStats, SiteVideo } from './types';

/** Helpers for reading site JSON: loose shapes, defensive reads, and the video-node walker. */

export type Json = Record<string, unknown>;

const MAX_DEPTH = 80;
const MAX_NODES = 400_000;
const MAX_PATHS = 20;

export function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function num(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
}

export function httpUrl(value: unknown): string | undefined {
  const url = str(value);
  return url && /^https?:\/\//.test(url) ? url : undefined;
}

export function get(value: unknown, ...path: (string | number)[]): unknown {
  let current = value;
  for (const key of path) {
    if (Array.isArray(current) && typeof key === 'number') current = current[key];
    else if (isObject(current) && typeof key === 'string') current = current[key];
    else return undefined;
  }
  return current;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

/** The first value `read` finds on the last object in `chain`, then on the ones before it. */
export function nearest<T>(chain: Json[], read: (node: Json) => T | undefined): T | undefined {
  for (let i = chain.length - 1; i >= 0; i--) {
    const value = read(chain[i]!);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** A Unix time in seconds, as ISO 8601; only plausible post times (2004 to 2100). */
export function unixTime(value: unknown): string | undefined {
  const seconds = num(value);
  return seconds && seconds > 1.07e9 && seconds < 4.1e9 ? new Date(seconds * 1000).toISOString() : undefined;
}

/** A DASH manifest, as XML; sites sometimes URL-encode it. */
export function manifestXml(value: unknown): string | undefined {
  let xml = str(value);
  if (!xml) return undefined;
  if (/^%3C/i.test(xml)) {
    try {
      xml = decodeURIComponent(xml.replace(/\+/g, ' '));
    } catch {
      return undefined;
    }
  }
  return xml.includes('<MPD') ? xml : undefined;
}

/** The first value under `key` within `root`, searching breadth-first up to `depth` levels. */
export function findKey(root: unknown, key: string, depth: number): unknown {
  let level: unknown[] = [root];
  for (let d = 0; d <= depth && level.length > 0; d++) {
    const next: unknown[] = [];
    for (const value of level) {
      if (Array.isArray(value)) next.push(...value);
      else if (isObject(value)) {
        if (value[key] !== undefined) return value[key];
        next.push(...Object.values(value).filter((v) => v !== null && typeof v === 'object'));
      }
    }
    level = next;
  }
  return undefined;
}

/**
 * Parses a GraphQL or page response body. Meta's sites prefix some with
 * `for (;;);` and stream others as one JSON document per line. Lines that
 * fail to parse but match `hint` (they mentioned video fields) are counted.
 */
export function parseResponseText(text: string, stats?: ExtractStats, hint?: RegExp): unknown[] {
  const body = text.replace(/^\s*for\s*\(;;\);/, '');
  try {
    return [JSON.parse(body)];
  } catch {
    const documents: unknown[] = [];
    for (const line of body.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        documents.push(JSON.parse(line));
      } catch {
        if (stats && hint?.test(line)) stats.parseErrors++;
      }
    }
    return documents;
  }
}

/**
 * Finds every object `isVideoNode` accepts in a parsed document and reads
 * it with `read`, which gets the objects above it (nearest last) for
 * metadata. Video nodes aren't searched further. Duplicates are merged.
 */
export function walkVideos(
  root: unknown,
  isVideoNode: (node: Json) => boolean,
  read: (node: Json, chain: Json[]) => SiteVideo,
  stats?: ExtractStats,
): SiteVideo[] {
  const videos: SiteVideo[] = [];
  let visited = 0;
  const walk = (value: unknown, chain: Json[], path: string[]) => {
    if (++visited > MAX_NODES || path.length > MAX_DEPTH) return;
    if (Array.isArray(value)) {
      const arrayPath = path.at(-1)?.endsWith('[]') ? path : [...path.slice(0, -1), `${path.at(-1) ?? ''}[]`];
      for (const item of value) walk(item, chain, arrayPath);
      return;
    }
    if (!isObject(value)) return;
    if (isVideoNode(value)) {
      const video = read(value, chain);
      videos.push(video);
      if (stats) {
        stats.videoNodes++;
        if (video.dashManifests.length || video.dashUrls.length) stats.withDash++;
        if (video.files.length) stats.withFiles++;
        if (video.hlsUrls.length) stats.withHls++;
        if (video.live) stats.live++;
        const where = path.slice(-8).join('.');
        if (stats.paths.length < MAX_PATHS && !stats.paths.includes(where)) stats.paths.push(where);
      }
      return;
    }
    const next = [...chain, value];
    for (const [key, child] of Object.entries(value)) {
      if (child !== null && typeof child === 'object') walk(child, next, [...path, key]);
    }
  };
  walk(root, [], []);
  return mergeVideos(videos);
}

/** The same video often appears several times (feed item, prefetch, reel); combine them. */
export function mergeVideos(videos: SiteVideo[]): SiteVideo[] {
  const byId = new Map<string, SiteVideo>();
  for (const video of videos) {
    const key = `${video.site}:${video.id}`;
    const existing = byId.get(key);
    if (!existing) {
      byId.set(key, { ...video });
      continue;
    }
    existing.dashManifests = unique([...existing.dashManifests, ...video.dashManifests]);
    existing.dashUrls = unique([...existing.dashUrls, ...video.dashUrls]);
    existing.hlsUrls = unique([...existing.hlsUrls, ...video.hlsUrls]);
    for (const file of video.files) if (!existing.files.some((f) => f.url === file.url)) existing.files.push(file);
    if (video.kind !== 'video') existing.kind = video.kind;
    existing.live ||= video.live;
    existing.title ??= video.title;
    existing.author ??= video.author;
    existing.caption ??= video.caption;
    existing.publishedAt ??= video.publishedAt;
    existing.postUrl ??= video.postUrl;
    existing.duration ??= video.duration;
    existing.width ??= video.width;
    existing.height ??= video.height;
    existing.position ??= video.position;
  }
  return [...byId.values()];
}

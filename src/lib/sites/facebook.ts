import type { ExtractStats, SiteVideo } from './types';

/**
 * Facebook video data, read from what the page already received: the JSON
 * in its initial HTML (Relay prefetched data) and its GraphQL responses.
 * Key names and nesting follow yt-dlp's Facebook extractor, the best public
 * record of them; when Facebook changes them, this file is where to look.
 */

/** Cheap test before parsing a (possibly huge) JSON document. */
export const FACEBOOK_HINT =
  /"(?:dash_manifest|playable_url|browser_native_(?:hd|sd)_url|videoDeliveryResponseFragment|progressive_urls|hls_playlist_url)/;

/** Keys that make an object a video node. */
const DELIVERY_KEYS = [
  'playable_url',
  'playable_url_quality_hd',
  'playable_url_dash',
  'browser_native_hd_url',
  'browser_native_sd_url',
  'dash_manifest',
  'videoDeliveryLegacyFields',
  'videoDeliveryResponseFragment',
];

/** Direct MP4 keys, best first, with the quality they carry. */
const FILE_KEYS: [string, string][] = [
  ['browser_native_hd_url', 'HD'],
  ['playable_url_quality_hd', 'HD'],
  ['browser_native_sd_url', 'SD'],
  ['playable_url', 'SD'],
];

/** Where an inline manifest may sit (yt-dlp's extract_dash_manifest). */
const MANIFEST_KEYS = ['dash_manifest', 'dash_manifest_xml_string', 'manifest_xml', 'playlist'];

const MAX_DEPTH = 80;
const MAX_NODES = 400_000;
const MAX_PATHS = 20;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function num(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
}

function httpUrl(value: unknown): string | undefined {
  const url = str(value);
  return url && /^https?:\/\//.test(url) ? url : undefined;
}

function get(value: unknown, ...path: (string | number)[]): unknown {
  let current = value;
  for (const key of path) {
    if (Array.isArray(current) && typeof key === 'number') current = current[key];
    else if (isObject(current) && typeof key === 'string') current = current[key];
    else return undefined;
  }
  return current;
}

/**
 * Parses a GraphQL or page response body. Facebook prefixes some with
 * `for (;;);` and streams others as one JSON document per line.
 */
export function parseResponseText(text: string, stats?: ExtractStats): unknown[] {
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
        if (stats && FACEBOOK_HINT.test(line)) stats.parseErrors++;
      }
    }
    return documents;
  }
}

/** Manifests arrive as XML, sometimes URL-encoded. */
function manifestXml(value: unknown): string | undefined {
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

function isVideoNode(node: Json): boolean {
  return DELIVERY_KEYS.some((key) => node[key] !== undefined && node[key] !== null && node[key] !== '');
}

/** The first value `read` finds on the node, then on its ancestors, nearest first. */
function nearest<T>(chain: Json[], read: (node: Json) => T | undefined): T | undefined {
  for (let i = chain.length - 1; i >= 0; i--) {
    const value = read(chain[i]!);
    if (value !== undefined) return value;
  }
  return undefined;
}

function facebookUrl(value: unknown): string | undefined {
  const url = httpUrl(value);
  return url && /^https:\/\/([a-z0-9-]+\.)*facebook\.com\//.test(url) ? url : undefined;
}

function unixTime(value: unknown): string | undefined {
  const seconds = num(value);
  // Plausible post times only: 2004 (Facebook's launch) to 2100.
  return seconds && seconds > 1.07e9 && seconds < 4.1e9 ? new Date(seconds * 1000).toISOString() : undefined;
}

function readVideo(node: Json, chain: Json[]): SiteVideo {
  const legacy = isObject(node.videoDeliveryLegacyFields) ? node.videoDeliveryLegacyFields : node;
  const result = get(node, 'videoDeliveryResponseFragment', 'videoDeliveryResponseResult');

  const files: SiteVideo['files'] = [];
  for (const source of [legacy, node]) {
    for (const [key, quality] of FILE_KEYS) {
      const url = httpUrl(source[key]);
      if (url) files.push({ url, quality });
    }
  }
  for (const entry of asArray(get(result, 'progressive_urls'))) {
    const url = httpUrl(get(entry, 'progressive_url'));
    if (url) files.push({ url, quality: str(get(entry, 'metadata', 'quality')) ?? 'SD' });
  }
  files.sort((a, b) => Number(b.quality === 'HD') - Number(a.quality === 'HD'));

  const dashManifests: string[] = [];
  for (const source of [legacy, node]) {
    for (const key of MANIFEST_KEYS) {
      const xml = manifestXml(source[key]);
      if (xml) dashManifests.push(xml);
    }
  }
  for (const entry of asArray(get(result, 'dash_manifests'))) {
    const xml = manifestXml(get(entry, 'manifest_xml'));
    if (xml) dashManifests.push(xml);
  }
  const dashUrls = [
    httpUrl(legacy.playable_url_dash),
    httpUrl(node.playable_url_dash),
    ...asArray(get(result, 'dash_manifest_urls')).map((entry) => httpUrl(get(entry, 'manifest_url'))),
  ];
  const hlsUrls = asArray(get(result, 'hls_playlist_urls')).map((entry) => httpUrl(get(entry, 'hls_playlist_url')));

  const all = [...chain, node];
  const postUrl = nearest(all, (n) => facebookUrl(n.permalink_url) ?? facebookUrl(n.url) ?? facebookUrl(n.shareable_url));
  const isStory = all.some((n) =>
    Object.keys(n).some((key) => /story_bucket|unified_stories|story_card/i.test(key)) ||
    /^Story(Bucket|Card)$/.test(String(n.__typename ?? '')),
  );
  const isReel =
    all.some((n) => n.short_form_video_context !== undefined) || (postUrl !== undefined && postUrl.includes('/reel/'));

  const milliseconds = num(node.playable_duration_in_ms);
  const id = str(node.id) ?? str(node.videoId) ?? str(node.video_id) ?? String(num(node.id) ?? num(node.videoId) ?? '');
  return {
    site: 'facebook',
    id: id || (files[0]?.url ?? dashUrls.find(Boolean) ?? 'unknown'),
    kind: isStory ? 'story' : isReel ? 'reel' : 'video',
    dashManifests: unique(dashManifests),
    dashUrls: unique(dashUrls.filter((u): u is string => u !== undefined)),
    hlsUrls: unique(hlsUrls.filter((u): u is string => u !== undefined)),
    files: files.filter((file, i) => files.findIndex((f) => f.url === file.url) === i),
    live: node.is_live_streaming === true || node.broadcast_status === 'LIVE' || undefined,
    title: str(get(node, 'title', 'text')) ?? str(node.name),
    author: nearest(
      all,
      (n) =>
        str(get(n, 'owner', 'name')) ??
        str(get(n, 'short_form_video_context', 'video_owner', 'name')) ??
        str(get(n, 'story_bucket_owner', 'name')) ??
        str(get(n, 'actors', 0, 'name')),
    ),
    caption: nearest(
      all,
      (n) => str(get(n, 'message', 'text')) ?? str(get(n, 'savable_description', 'text')),
    ),
    publishedAt:
      nearest(all, (n) => unixTime(n.publish_time) ?? unixTime(n.creation_time)) ??
      // Feed posts keep their time in a side branch, not above the video:
      // look inside each enclosing post, nearest first.
      nearest(chain, (n) => (isPost(n) ? unixTime(findKey(n, 'creation_time', 8)) : undefined)),
    postUrl,
    duration: milliseconds !== undefined ? milliseconds / 1000 : num(node.length_in_second),
    width: num(node.original_width) ?? num(node.width),
    height: num(node.original_height) ?? num(node.height),
  };
}

function isPost(node: Json): boolean {
  return Array.isArray(node.attachments) || node.__typename === 'Story';
}

/** The first value under `key` within `root`, searching breadth-first up to `depth` levels. */
function findKey(root: unknown, key: string, depth: number): unknown {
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

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

/**
 * Finds every video node in a parsed document, with its formats and
 * whatever metadata sits on it or on the objects around it.
 */
export function findFacebookVideos(root: unknown, stats?: ExtractStats): SiteVideo[] {
  const videos: SiteVideo[] = [];
  let visited = 0;
  const walk = (value: unknown, chain: Json[], path: string[]) => {
    if (++visited > MAX_NODES || path.length > MAX_DEPTH) return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, chain, path.at(-1)?.endsWith('[]') ? path : [...path.slice(0, -1), `${path.at(-1) ?? ''}[]`]);
      return;
    }
    if (!isObject(value)) return;
    if (isVideoNode(value)) {
      const video = readVideo(value, chain);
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
    const existing = byId.get(video.id);
    if (!existing) {
      byId.set(video.id, { ...video });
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
  }
  return [...byId.values()];
}

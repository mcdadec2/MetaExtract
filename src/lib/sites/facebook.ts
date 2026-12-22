import {
  asArray,
  findKey,
  get,
  httpUrl,
  isObject,
  manifestXml,
  nearest,
  num,
  str,
  unique,
  unixTime,
  walkVideos,
  type Json,
} from './json';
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

function isVideoNode(node: Json): boolean {
  return DELIVERY_KEYS.some((key) => node[key] !== undefined && node[key] !== null && node[key] !== '');
}

function facebookUrl(value: unknown): string | undefined {
  const url = httpUrl(value);
  return url && /^https:\/\/([a-z0-9-]+\.)*facebook\.com\//.test(url) ? url : undefined;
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

/**
 * Finds every video node in a parsed document, with its formats and
 * whatever metadata sits on it or on the objects around it.
 */
export function findFacebookVideos(root: unknown, stats?: ExtractStats): SiteVideo[] {
  return walkVideos(root, isVideoNode, readVideo, stats);
}

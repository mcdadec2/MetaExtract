import { asArray, get, httpUrl, manifestXml, nearest, num, str, unixTime, walkVideos, type Json } from './json';
import type { ExtractStats, Position, SiteVideo } from './types';

/**
 * Instagram video data, read from what the page already received: the JSON
 * in its initial HTML (Relay prefetched data, `xig_polaris_media`) and its
 * GraphQL and /api/v1/ responses. Media items follow yt-dlp's Instagram
 * extractor: `video_versions[]` (single MP4 files), `video_dash_manifest`
 * (inline DASH), `pk`, `user.username`, `caption.text`, `taken_at`,
 * `video_duration`, with carousels in `carousel_media[]` and stories in
 * `reels[…].items[]`. `product_type`, `code` and `expiring_at` aren't
 * read by yt-dlp; they only refine labels and links when present.
 */

/** Cheap test before parsing a (possibly huge) JSON document. */
export const INSTAGRAM_HINT = /"(?:video_versions|video_dash_manifest)"/;

function isVideoNode(node: Json): boolean {
  return asArray(node.video_versions).length > 0 || manifestXml(node.video_dash_manifest) !== undefined;
}

/** Index and count when the node is one item of a carousel or a story tray. */
function position(node: Json, chain: Json[]): Position | undefined {
  const parent = chain.at(-1);
  for (const key of ['carousel_media', 'items']) {
    const siblings = asArray(parent?.[key]);
    const index = siblings.indexOf(node);
    if (index >= 0 && siblings.length > 1) return { index: index + 1, count: siblings.length };
  }
  return undefined;
}

function readVideo(node: Json, chain: Json[]): SiteVideo {
  const all = [...chain, node];

  // video_versions lists the same video at several sizes (sometimes twice); keep one per height, largest first.
  const files: SiteVideo['files'] = [];
  const seenHeights = new Set<number>();
  const versions = asArray(node.video_versions)
    .map((v) => ({ url: httpUrl(get(v, 'url')), width: num(get(v, 'width')), height: num(get(v, 'height')) }))
    .filter((v): v is { url: string; width: number | undefined; height: number | undefined } => v.url !== undefined)
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
  for (const version of versions) {
    if (version.height && seenHeights.has(version.height)) continue;
    if (version.height) seenHeights.add(version.height);
    if (files.some((f) => f.url === version.url)) continue;
    files.push({ url: version.url, quality: version.height ? `${version.height}p` : 'MP4' });
  }

  const pk = (str(node.pk) ?? (num(node.pk) ? String(node.pk) : undefined) ?? str(node.id))?.split('_')[0];
  const productType = str(node.product_type);
  const isStory =
    productType === 'story' ||
    node.expiring_at !== undefined ||
    chain.some((n) => n.reels_media !== undefined || n.reel_type !== undefined || (n.reels !== undefined && typeof n.reels === 'object'));
  const isReel = !isStory && productType === 'clips';
  const author = nearest(all, (n) => str(get(n, 'user', 'username')) ?? str(get(n, 'owner', 'username')));
  const code = nearest(all, (n) => str(n.code) ?? str(n.shortcode));
  const postUrl =
    isStory && author && pk
      ? `https://www.instagram.com/stories/${author}/${pk}/`
      : code
        ? `https://www.instagram.com/${isReel ? 'reel' : 'p'}/${code}/`
        : undefined;

  return {
    site: 'instagram',
    id: pk ?? code ?? files[0]?.url ?? 'unknown',
    kind: isStory ? 'story' : isReel ? 'reel' : 'video',
    dashManifests: [manifestXml(node.video_dash_manifest)].filter((m): m is string => m !== undefined),
    dashUrls: [],
    hlsUrls: [],
    files,
    title: str(node.title),
    author,
    caption: nearest(all, (n) => str(get(n, 'caption', 'text'))),
    publishedAt: nearest(all, (n) => unixTime(n.taken_at)),
    postUrl,
    duration: num(node.video_duration),
    width: num(node.original_width) ?? versions[0]?.width,
    height: num(node.original_height) ?? versions[0]?.height,
    position: position(node, chain),
  };
}

export function findInstagramVideos(root: unknown, stats?: ExtractStats): SiteVideo[] {
  return walkVideos(root, isVideoNode, readVideo, stats);
}

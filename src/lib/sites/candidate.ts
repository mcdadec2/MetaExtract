import { codecInfo, playbackWarning } from '../codecs';
import { mediaId } from '../store';
import type { Rendition } from '../streams/types';
import type { MediaCandidate, SiteDetails, SiteFile } from '../types';
import { SITE_LABEL, type SiteVideo } from './types';

/** One popup entry per site video: its best stream, with single files as extra choices. */
export function candidateFromSiteVideo(video: SiteVideo, pageUrl: string, pageTitle: string): MediaCandidate {
  const site: SiteDetails = {
    name: video.site,
    videoId: video.id,
    kind: video.kind,
    title: video.title,
    author: video.author,
    caption: video.caption,
    publishedAt: video.publishedAt,
    postUrl: video.postUrl,
    duration: video.duration,
    width: video.width,
    height: video.height,
    position: video.position,
  };
  const files = video.files.map((file) => ({ url: file.url, label: `${file.quality} · single MP4 file` }));
  const base = {
    id: mediaId(`${video.site}:${video.id}`),
    source: 'site' as const,
    pageUrl,
    pageTitle,
    detectedAt: Date.now(),
    site,
    files,
    blocked: video.live ? ('live' as const) : undefined,
  };
  const manifestText = video.dashManifests[0];
  if (manifestText) {
    // The manifest came inline; `url` only names the video (the post).
    return { ...base, kind: 'dash', url: video.postUrl ?? pageUrl, manifestText };
  }
  if (video.dashUrls[0]) return { ...base, kind: 'dash', url: video.dashUrls[0] };
  if (video.hlsUrls[0]) return { ...base, kind: 'hls', url: video.hlsUrls[0] };
  return { ...base, kind: 'progressive', url: video.files[0]!.url, mimeType: 'video/mp4' };
}

const KIND_RANK: Record<MediaCandidate['kind'], number> = { dash: 2, hls: 1, progressive: 0 };

/**
 * Combines a new report of a site video with what's listed: keeps the best
 * stream (re-reading it if it changed), adds files, fills in details.
 */
export function mergeSiteCandidate(existing: MediaCandidate, incoming: MediaCandidate): MediaCandidate {
  const better =
    KIND_RANK[incoming.kind] > KIND_RANK[existing.kind] ||
    (incoming.kind === existing.kind && incoming.manifestText !== undefined && existing.manifestText === undefined);
  const merged: MediaCandidate = better
    ? { ...existing, kind: incoming.kind, url: incoming.url, manifestText: incoming.manifestText, stream: undefined, streamError: undefined }
    : { ...existing };
  const files = [...(existing.files ?? [])];
  for (const file of incoming.files ?? []) if (!files.some((f) => f.url === file.url)) files.push(file);
  merged.files = files;
  // New files change the choices; read them again.
  if (files.length !== (existing.files ?? []).length && !better) merged.stream = undefined;
  merged.blocked = incoming.blocked ?? existing.blocked;
  if (existing.site && incoming.site) {
    const site = { ...existing.site };
    for (const key of Object.keys(incoming.site) as (keyof SiteDetails)[]) {
      if (site[key] === undefined) (site as Record<string, unknown>)[key] = incoming.site[key];
    }
    if (incoming.site.kind !== 'video') site.kind = incoming.site.kind;
    merged.site = site;
  }
  return merged;
}

/**
 * A short title for a video: its own title, else the caption's start, else
 * who posted it; with its place in a carousel or story tray ("(2/3)").
 */
export function displayTitle(candidate: MediaCandidate): string | undefined {
  const site = candidate.site;
  if (!site) return undefined;
  const caption = site.caption?.split('\n')[0]?.trim();
  const base =
    site.title ??
    (caption
      ? caption.length > 60
        ? `${caption.slice(0, 60).replace(/\s+\S*$/, '')}…`
        : caption
      : `${site.author ?? SITE_LABEL[site.name]} ${site.kind}`);
  return site.position ? `${base} (${site.position.index}/${site.position.count})` : base;
}

/** Single files as quality choices, labeled with their codec once probed ("HD · single MP4 file · H.264"). */
export function fileChoices(files: SiteFile[] | undefined): Rendition[] {
  return (files ?? []).map((file, i) => {
    const video = codecInfo(file.videoCodec);
    const audio = codecInfo(file.audioCodec);
    return {
      id: `file:${i}`,
      label: video ? `${file.label} · ${video.name}` : file.label,
      videoCodec: video?.name,
      audioCodec: audio?.name,
      warning: playbackWarning(video) ?? playbackWarning(audio),
    };
  });
}

/**
 * Orders a video's choices so the default (first) plays in QuickTime when
 * anything does: normally the stream's qualities, then single files; but
 * when the best stream quality may not play there (Facebook often gives
 * Chrome only VP9 or AV1), single files that aren't known to have the same
 * problem go first.
 */
export function playableDefault(streamChoices: Rendition[], files: Rendition[]): Rendition[] {
  if (!streamChoices[0]?.warning) return [...streamChoices, ...files];
  const playable = files.filter((file) => !file.warning);
  return [...playable, ...streamChoices, ...files.filter((file) => file.warning)];
}

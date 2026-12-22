import type { DetectionSource, MediaCandidate } from './types';

/**
 * The JSON written next to each saved video. Fields a source can't provide
 * yet are null, so the shape stays the same as site adapters fill more in.
 */
export interface Sidecar {
  schemaVersion: 1;
  site: string;
  /** 'video', 'reel' or 'story' for site videos (Facebook, Instagram); 'page' for anything else. */
  kind: string;
  postUrl: string | null;
  author: string | null;
  title: string | null;
  caption: string | null;
  publishedAt: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  /** Codecs of the saved file ("H.264", "HEVC", "AAC"); null when not known (progressive files). */
  videoCodec: string | null;
  audioCodec: string | null;
  expiresAt: string | null;
  mediaUrl: string;
  mimeType: string | null;
  size: number | null;
  sourceTier: DetectionSource;
  savedAt: string;
}

export function siteName(pageUrl: string | undefined, mediaUrl: string): string {
  for (const url of [pageUrl, mediaUrl]) {
    if (!url) continue;
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      // try the next one
    }
  }
  return 'unknown';
}

/** Details known only after downloading (streams report them from their manifest). */
export interface SidecarExtras {
  duration?: number;
  width?: number;
  height?: number;
  videoCodec?: string;
  audioCodec?: string;
  /** Size and type of the saved file, when they differ from what was detected. */
  size?: number;
  mimeType?: string;
}

export function buildSidecar(candidate: MediaCandidate, savedAt: Date, extras: SidecarExtras = {}): Sidecar {
  const site = candidate.site;
  return {
    schemaVersion: 1,
    site: siteName(candidate.pageUrl, candidate.url),
    kind: site?.kind ?? 'page',
    postUrl: site?.postUrl ?? candidate.pageUrl ?? null,
    author: site?.author ?? null,
    title: site ? (site.title ?? null) : (candidate.pageTitle ?? null),
    caption: site?.caption ?? null,
    publishedAt: site?.publishedAt ?? null,
    duration: extras.duration ?? site?.duration ?? null,
    width: extras.width ?? site?.width ?? null,
    height: extras.height ?? site?.height ?? null,
    videoCodec: extras.videoCodec ?? null,
    audioCodec: extras.audioCodec ?? null,
    expiresAt: null,
    mediaUrl: candidate.url,
    mimeType: extras.mimeType ?? candidate.mimeType ?? null,
    size: extras.size ?? candidate.size ?? null,
    sourceTier: candidate.source,
    savedAt: savedAt.toISOString(),
  };
}

/** chrome.downloads can't take a Blob from a service worker, so use a data: URL. */
export function sidecarDataUrl(sidecar: Sidecar): string {
  const bytes = new TextEncoder().encode(JSON.stringify(sidecar, null, 2));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:application/json;base64,${btoa(binary)}`;
}

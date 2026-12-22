export type SiteName = 'facebook' | 'instagram';

export const SITE_LABEL: Record<SiteName, string> = { facebook: 'Facebook', instagram: 'Instagram' };

/** Where a video sits among its siblings: a carousel post's items, a story tray. */
export interface Position {
  /** 1-based. */
  index: number;
  count: number;
}

/** A video a site adapter found in the page's own data (see docs/PLAN.md §4.1, tier 1). */
export interface SiteVideo {
  site: SiteName;
  /** The site's id for the video; stable across feed, reel and story views. */
  id: string;
  kind: 'video' | 'reel' | 'story';
  /** Inline DASH manifests (MPD XML), best source of quality. */
  dashManifests: string[];
  dashUrls: string[];
  hlsUrls: string[];
  /** Single-file MP4s with video and audio, best first. */
  files: { url: string; quality: string }[];
  live?: boolean;
  title?: string;
  author?: string;
  caption?: string;
  /** ISO 8601. */
  publishedAt?: string;
  postUrl?: string;
  /** Seconds. */
  duration?: number;
  width?: number;
  height?: number;
  position?: Position;
}

/** What an adapter saw, for the diagnostic report. Holds no URLs or text from the page. */
export interface ExtractStats {
  /** JSON documents read, by where they came from. */
  documents: Record<string, number>;
  /** Documents that mentioned video fields but failed to parse. */
  parseErrors: number;
  videoNodes: number;
  withDash: number;
  withFiles: number;
  withHls: number;
  live: number;
  /** Where video nodes sat in the JSON, array indexes collapsed: "data.node.attachments[].media". */
  paths: string[];
}

export function emptyStats(): ExtractStats {
  return { documents: {}, parseErrors: 0, videoNodes: 0, withDash: 0, withFiles: 0, withHls: 0, live: 0, paths: [] };
}

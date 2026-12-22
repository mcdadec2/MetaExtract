import type { Position, SiteName } from './sites/types';
import type { StreamBlock, StreamInfo } from './streams/types';

/** How the media is delivered. */
export type MediaKind = 'progressive' | 'hls' | 'dash';

/** Which detection tier found the media (see docs/PLAN.md §4.1): site adapters, network, or the DOM. */
export type DetectionSource = 'site' | 'network' | 'dom';

/** A single-file version of a site video, with what a header probe learned about it. */
export interface SiteFile {
  url: string;
  label: string;
  /** Set once probed (whatever the outcome). */
  probed?: boolean;
  /** Sample entry types, e.g. 'avc1', 'mp4a'. */
  videoCodec?: string;
  audioCodec?: string;
  /** Saved through the engine as a standard MP4 when true. */
  fragmented?: boolean;
}

/** What a site adapter knows about a video, for titles, filenames and the sidecar. */
export interface SiteDetails {
  name: SiteName;
  videoId: string;
  kind: 'video' | 'reel' | 'story';
  title?: string;
  author?: string;
  caption?: string;
  /** ISO 8601. */
  publishedAt?: string;
  postUrl?: string;
  duration?: number;
  width?: number;
  height?: number;
  /** Which item of a carousel or story tray. */
  position?: Position;
}

export interface MediaCandidate {
  /** Stable id derived from the URL, unique within a tab. */
  id: string;
  url: string;
  kind: MediaKind;
  source: DetectionSource;
  mimeType?: string;
  /** Total size in bytes, when the server told us. */
  size?: number;
  pageUrl?: string;
  pageTitle?: string;
  detectedAt: number;
  /** HLS/DASH only: qualities read from the manifest, once inspected. */
  stream?: StreamInfo;
  /** HLS/DASH only: why the manifest couldn't be read. */
  streamError?: string;
  /** Set by site adapters. */
  site?: SiteDetails;
  /** A DASH manifest the page already had; read instead of fetching `url`. */
  manifestText?: string;
  /** Single-file versions offered next to a stream's qualities. */
  files?: SiteFile[];
  /** Why it can't be saved (e.g. a live broadcast). */
  blocked?: StreamBlock;
}

/** What the content script reports for each media URL it finds in the DOM. */
export interface DomMediaReport {
  url: string;
  kind: MediaKind;
  mimeType?: string;
  pageUrl: string;
  pageTitle: string;
}

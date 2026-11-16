import type { Job } from '../jobs';
import type { MediaCandidate } from '../types';
import type { ExtractStats } from './types';

/** Facebook CDN traffic seen in a tab, by what it looked like. */
export interface NetworkCounts {
  /** Byte-range pieces (bytestart/byteend): what Facebook's player fetches. */
  rangePieces: number;
  /** Whole media files. */
  files: number;
  other: number;
}

export function emptyNetworkCounts(): NetworkCounts {
  return { rangePieces: 0, files: 0, other: 0 };
}

/** A page path with ids and tokens replaced, e.g. "/reel/:id". */
export function genericPath(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).pathname
      .replace(/[A-Za-z0-9_-]{20,}/g, ':token')
      .replace(/\d{3,}/g, ':id');
  } catch {
    return undefined;
  }
}

/**
 * What the user can paste into a bug report: what the Facebook adapter
 * found and how downloads went. It leaves out URLs, names, captions and
 * anything else from the user's feed.
 */
export function buildReport(input: {
  version: string;
  browser: string;
  pageUrl?: string;
  stats?: ExtractStats;
  network?: NetworkCounts;
  candidates: MediaCandidate[];
  jobs: Job[];
}): string {
  const host = input.pageUrl ? new URL(input.pageUrl).hostname : undefined;
  return JSON.stringify(
    {
      report: 'MetaExtract diagnostics',
      extension: input.version,
      browser: input.browser,
      page: { host, path: genericPath(input.pageUrl) },
      adapter: input.stats ?? 'no data from the page script (is the page fully loaded?)',
      facebookCdnRequests: input.network ?? emptyNetworkCounts(),
      found: input.candidates.map((c) => ({
        source: c.source,
        kind: c.kind,
        siteKind: c.site?.kind,
        inlineManifest: c.manifestText !== undefined,
        manifestSize: c.manifestText?.length,
        singleFiles: (c.files ?? []).map((f) => ({
          quality: f.label,
          probed: f.probed ?? false,
          videoCodec: f.videoCodec,
          audioCodec: f.audioCodec,
          fragmented: f.fragmented,
        })),
        qualities: c.stream?.renditions.map((r) => r.label),
        blocked: c.blocked ?? c.stream?.blocked,
        error: c.streamError,
        has: c.site && {
          title: c.site.title !== undefined,
          author: c.site.author !== undefined,
          caption: c.site.caption !== undefined,
          publishedAt: c.site.publishedAt !== undefined,
          postUrl: c.site.postUrl !== undefined,
        },
      })),
      recentDownloads: input.jobs
        .filter((job) => job.candidate.site || (host && job.candidate.pageUrl?.includes(host)))
        .slice(0, 10)
        .map((job) => ({
          state: job.state,
          kind: job.candidate.kind,
          quality: job.renditionLabel,
          videoCodec: job.videoCodec,
          audioCodec: job.audioCodec,
          error: job.error,
        })),
    },
    null,
    2,
  );
}

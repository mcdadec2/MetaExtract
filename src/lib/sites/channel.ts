import type { ExtractStats, SiteVideo } from './types';

/**
 * window.postMessage channel from the page-world script to the content
 * script relay. Pages can post here too, so the background validates
 * everything that arrives.
 */
export const SITE_CHANNEL = 'metaextract:site-videos';

export interface SiteMessage {
  channel: typeof SITE_CHANNEL;
  videos: SiteVideo[];
  stats: ExtractStats;
}

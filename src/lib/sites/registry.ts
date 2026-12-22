import { FACEBOOK_HINT, findFacebookVideos } from './facebook';
import { findInstagramVideos, INSTAGRAM_HINT } from './instagram';
import type { ExtractStats, SiteName, SiteVideo } from './types';

/** What the page-world script needs to know about each supported site. */
export interface SiteAdapter {
  name: SiteName;
  /** Hostnames the adapter runs on (and post links must be on). */
  host: RegExp;
  /** Cheap test before parsing a document. */
  hint: RegExp;
  /** Responses worth reading: the site's own data endpoints. */
  dataPath: RegExp;
  find(root: unknown, stats?: ExtractStats): SiteVideo[];
}

export const SITE_ADAPTERS: SiteAdapter[] = [
  {
    name: 'facebook',
    host: /(^|\.)facebook\.com$/,
    hint: FACEBOOK_HINT,
    dataPath: /^\/api\/graphql(\/|$)|^\/ajax\//,
    find: findFacebookVideos,
  },
  {
    name: 'instagram',
    host: /(^|\.)instagram\.com$/,
    hint: INSTAGRAM_HINT,
    // /api/graphql and /graphql/query have no trailing slash; /api/v1/… covers the REST endpoints.
    dataPath: /^\/(api\/graphql|graphql\/query)(\/|$)|^\/api\/v1\//,
    find: findInstagramVideos,
  },
];

export function adapterForHost(hostname: string): SiteAdapter | undefined {
  return SITE_ADAPTERS.find((adapter) => adapter.host.test(hostname));
}

export function adapterNamed(name: unknown): SiteAdapter | undefined {
  return SITE_ADAPTERS.find((adapter) => adapter.name === name);
}

/** CDNs whose traffic the diagnostic report counts. */
export const SITE_CDN = /(^|\.)(fbcdn\.net|cdninstagram\.com)$/;

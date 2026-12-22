import { cdnUrl, facebookManifest } from './facebook';

/**
 * Instagram-shaped test data, modeled on the key paths yt-dlp's Instagram
 * extractor reads: media items with `video_versions[]` and an inline
 * `video_dash_manifest` (the same manifest format as Facebook's), in Relay
 * prefetched page data, GraphQL responses, and /api/v1/feed/reels_media/.
 * Media URLs point at `cdn` (a fake *.cdninstagram.com in e2e tests), which
 * maps file names the same way as the Facebook fake.
 */

export const POST_PK = '3500000000000000001';
export const REEL_PK = '3500000000000000002';
export const STORY_PK = '3500000000000000004';
export const CAROUSEL_FIRST_PK = '3500000000000000011';
export const CAROUSEL_LAST_PK = '3500000000000000013';

function versions(cdn: string, file: string) {
  return [
    { type: 101, width: 320, height: 180, url: cdnUrl(cdn, file) },
    // Instagram repeats sizes under other type ids; same picture, other URL.
    { type: 102, width: 320, height: 180, url: `${cdnUrl(cdn, file)}&dup=1` },
    { type: 103, width: 192, height: 108, url: `${cdnUrl(cdn, 'sample.mp4')}&size=small` },
  ];
}

function relay(queryName: string, data: unknown): unknown {
  return {
    require: [
      [
        'ScheduledServerJS',
        'handle',
        null,
        [{ __bbox: { require: [['RelayPrefetchedStreamCache', 'next', [], [queryName, { __bbox: { complete: true, result: { data } } }]]] } }],
      ],
    ],
  };
}

/** A post page's initial JSON: `xig_polaris_media`, as yt-dlp reads it. */
export function postDocument(cdn: string): unknown {
  return relay('adp_PolarisPostRootQueryRelayPreloader_1', {
    xig_polaris_media: {
      if_not_gated_logged_out: {
        items: [
          {
            pk: POST_PK,
            id: `${POST_PK}_100`,
            code: 'DAbCdEfGhIj',
            media_type: 2,
            product_type: 'feed',
            taken_at: 1730004000,
            user: { pk: '100', username: 'ada.codes', full_name: 'Ada' },
            caption: { text: 'Morning run along the river' },
            video_duration: 4.0,
            original_width: 320,
            original_height: 180,
            has_audio: true,
            video_versions: versions(cdn, 'sample.mp4'),
            video_dash_manifest: facebookManifest(cdn),
          },
        ],
      },
    },
  });
}

/** A GraphQL response for the reels tab, one reel. */
export function reelResponse(cdn: string): string {
  return JSON.stringify({
    data: {
      xdt_api__v1__clips__home__connection_v2: {
        edges: [
          {
            node: {
              media: {
                pk: REEL_PK,
                id: `${REEL_PK}_200`,
                code: 'C0dEReEl',
                media_type: 2,
                product_type: 'clips',
                taken_at: 1730005000,
                user: { pk: '200', username: 'grace.h' },
                caption: { text: 'Reel caption' },
                video_duration: 4.0,
                video_versions: versions(cdn, 'fragmented.mp4'),
              },
            },
          },
        ],
      },
    },
  });
}

/** /api/v1/feed/reels_media/: a story tray with a photo, then a video. */
export function storyResponse(cdn: string): string {
  return JSON.stringify({
    reels: {
      '300': {
        id: '300',
        reel_type: 'user_reel',
        user: { pk: '300', username: 'alan.t' },
        items: [
          { pk: '3500000000000000003', media_type: 1, product_type: 'story', taken_at: 1730006000, expiring_at: 1730092400, image_versions2: { candidates: [] } },
          {
            pk: STORY_PK,
            media_type: 2,
            product_type: 'story',
            taken_at: 1730006100,
            expiring_at: 1730092500,
            video_duration: 4.0,
            video_versions: versions(cdn, 'sample.mp4'),
          },
        ],
      },
    },
    status: 'ok',
  });
}

/** A carousel post: video, photo, video. */
export function carouselDocument(cdn: string): unknown {
  return relay('adp_PolarisPostRootQueryRelayPreloader_2', {
    xig_polaris_media: {
      if_not_gated_logged_out: {
        items: [
          {
            pk: '3500000000000000010',
            code: 'CaRoUsEl',
            media_type: 8,
            product_type: 'carousel_container',
            taken_at: 1730007000,
            user: { pk: '100', username: 'ada.codes' },
            caption: { text: 'Two clips and a photo' },
            carousel_media: [
              { pk: CAROUSEL_FIRST_PK, media_type: 2, video_versions: versions(cdn, 'sample.mp4'), video_duration: 4.0 },
              { pk: '3500000000000000012', media_type: 1, image_versions2: { candidates: [] } },
              { pk: CAROUSEL_LAST_PK, media_type: 2, video_versions: versions(cdn, 'sample.mp4'), video_dash_manifest: facebookManifest(cdn) },
            ],
          },
        ],
      },
    },
  });
}

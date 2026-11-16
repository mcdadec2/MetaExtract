/**
 * Facebook-shaped test data, modeled on the key paths yt-dlp's Facebook
 * extractor reads (Relay prefetched data in the page, GraphQL responses).
 * Media URLs point at `cdn` (a fake *.fbcdn.net in e2e tests), whose files
 * map onto tests/e2e/site: /v/…/<name>.mp4 → streams/mix/<name>.mp4, and
 * /v/…/sample.mp4 and fragmented.mp4 → media/.
 */

export const FEED_VIDEO_ID = '9001';
export const REEL_VIDEO_ID = '9002';
export const STORY_VIDEO_ID = '9003';
export const LIVE_VIDEO_ID = '9004';
export const WATCH_VIDEO_ID = '9005';

const SIGNED = 'efg=eyJ2ZW5jb2RlIn0&_nc_ht=video.fbcdn.net&oh=00_AYB1c2&oe=6745A1B2';

export function cdnUrl(cdn: string, file: string): string {
  return `${cdn}/v/t42.1790-2/${file}?${SIGNED}`;
}

const xmlEscape = (text: string) => text.replace(/&/g, '&amp;');

/**
 * A manifest shaped like Facebook's: one SegmentBase file per
 * Representation, absolute BaseURLs with signed query strings, AV1 at a
 * higher bandwidth than H.264, and AAC audio.
 */
export function facebookManifest(cdn: string, { av1Only = false } = {}): string {
  return [
    '<?xml version="1.0"?>',
    '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" minBufferTime="PT1.500S" type="static" mediaPresentationDuration="PT4.000S" maxSegmentDuration="PT0H0M2.000S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011,http://dashif.org/guidelines/dash264">',
    '<Period duration="PT4.000S">',
    '<AdaptationSet segmentAlignment="true" maxWidth="320" maxHeight="180" maxFrameRate="25" par="16:9" lang="und" subsegmentAlignment="true" subsegmentStartsWithSAP="1">',
    `<Representation id="1095812345v" mimeType="video/mp4" codecs="av01.0.00M.08" width="320" height="180" frameRate="25" sar="1:1" startWithSAP="1" bandwidth="400000" FBQualityClass="sd" FBQualityLabel="180p" FBPlaybackResolutionMos="0:100"><BaseURL>${xmlEscape(cdnUrl(cdn, 'stream-2.mp4'))}</BaseURL><SegmentBase indexRange="834-885" timescale="12800"><Initialization range="0-833"/></SegmentBase></Representation>`,
    av1Only
      ? ''
      : `<Representation id="1095854321v" mimeType="video/mp4" codecs="avc1.64000D" width="320" height="180" frameRate="25" sar="1:1" startWithSAP="1" bandwidth="300000" FBQualityClass="sd" FBQualityLabel="180p"><BaseURL>${xmlEscape(cdnUrl(cdn, 'stream-0.mp4'))}</BaseURL><SegmentBase indexRange="834-885" timescale="12800"><Initialization range="0-833"/></SegmentBase></Representation>`,
    '</AdaptationSet>',
    '<AdaptationSet segmentAlignment="true" lang="und" subsegmentAlignment="true" subsegmentStartsWithSAP="1">',
    `<Representation id="1095800000a" mimeType="audio/mp4" codecs="mp4a.40.2" audioSamplingRate="44100" startWithSAP="1" bandwidth="48000"><AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="2"/><BaseURL>${xmlEscape(cdnUrl(cdn, 'stream-3.mp4'))}</BaseURL><SegmentBase indexRange="765-816" timescale="44100"><Initialization range="0-764"/></SegmentBase></Representation>`,
    '</AdaptationSet>',
    '</Period>',
    '</MPD>',
  ].join('');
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

/** The page's initial JSON: a news feed with one video post. */
export function feedDocument(cdn: string): unknown {
  const story = {
    __typename: 'Story',
    id: 'UzpfSTEwMDo5MDAx',
    comet_sections: {
      content: {
        story: {
          actors: [{ __typename: 'User', id: '100', name: 'Ada Lovelace' }],
          message: { text: 'Our launch video' },
          url: 'https://www.facebook.com/ada/posts/pfbid0123',
          attachments: [
            {
              styles: {
                attachment: {
                  media: {
                    __typename: 'Video',
                    id: FEED_VIDEO_ID,
                    playable_duration_in_ms: 4000,
                    original_width: 320,
                    original_height: 180,
                    videoDeliveryLegacyFields: {
                      browser_native_hd_url: cdnUrl(cdn, 'sample.mp4'),
                      browser_native_sd_url: null,
                    },
                    videoDeliveryResponseFragment: {
                      videoDeliveryResponseResult: {
                        dash_manifests: [{ manifest_xml: facebookManifest(cdn) }],
                        progressive_urls: [{ progressive_url: cdnUrl(cdn, 'sample.mp4'), metadata: { quality: 'HD' } }],
                      },
                    },
                  },
                },
              },
            },
          ],
        },
      },
      // The post time sits in a side branch, not above the video.
      context_layout: {
        story: { comet_sections: { metadata: [{ story: { creation_time: 1730000000 } }] } },
      },
    },
  };
  return relay('adp_CometNewsFeedQueryRelayPreloader_1', {
    viewer: { news_feed: { edges: [{ node: { __typename: 'Video', id: FEED_VIDEO_ID } }, { node: story }] } },
  });
}

/**
 * A GraphQL response for opening a reel: `for (;;);`, then two JSON
 * documents on separate lines (Facebook streams deferred results), with the
 * manifest URL-encoded in the legacy field.
 */
export function reelResponse(cdn: string): string {
  const first = {
    data: {
      node: {
        __typename: 'Story',
        creation_story: {
          message: { text: 'Reel caption' },
          creation_time: 1730001000,
          short_form_video_context: {
            video_owner: { __typename: 'User', name: 'Grace Hopper' },
            shareable_url: `https://www.facebook.com/reel/${REEL_VIDEO_ID}`,
            playback_video: {
              __typename: 'Video',
              id: REEL_VIDEO_ID,
              length_in_second: 4,
              videoDeliveryLegacyFields: {
                browser_native_sd_url: cdnUrl(cdn, 'sample.mp4'),
                dash_manifest: encodeURIComponent(facebookManifest(cdn)),
              },
            },
          },
        },
      },
    },
  };
  const deferred = { label: 'FBReelsRootQuery$defer$footer', path: ['node'], data: { viewer_feedback: { can_like: true } } };
  return `for (;;);${JSON.stringify(first)}\r\n${JSON.stringify(deferred)}`;
}

/** A GraphQL response for a story bucket whose video only has a single-file URL. */
export function storyResponse(cdn: string): string {
  return JSON.stringify({
    data: {
      bucket: {
        __typename: 'StoryBucket',
        story_bucket_owner: { __typename: 'User', name: 'Alan Turing' },
        unified_stories: {
          edges: [
            {
              node: {
                creation_time: 1730002000,
                attachments: [
                  {
                    media: {
                      __typename: 'Video',
                      id: STORY_VIDEO_ID,
                      videoDeliveryResponseFragment: {
                        videoDeliveryResponseResult: {
                          progressive_urls: [{ progressive_url: cdnUrl(cdn, 'sample.mp4'), metadata: { quality: 'HD' } }],
                        },
                      },
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    },
  });
}

/** A live broadcast, which can't be saved yet. */
export function liveResponse(cdn: string): string {
  return JSON.stringify({
    data: {
      video: {
        __typename: 'Video',
        id: LIVE_VIDEO_ID,
        is_live_streaming: true,
        broadcast_status: 'LIVE',
        videoDeliveryLegacyFields: { browser_native_sd_url: cdnUrl(cdn, 'sample.mp4') },
      },
    },
  });
}

/**
 * A Watch page video whose stream qualities are all AV1 (as Facebook often
 * gives Chrome only VP9/AV1), with single files: HD fragmented H.264, SD
 * standard H.264.
 */
export function watchDocument(cdn: string): unknown {
  return relay('adp_CometVideoHomeQueryRelayPreloader_1', {
    video: {
      __typename: 'Video',
      id: WATCH_VIDEO_ID,
      title: { text: 'Watch: city at night' },
      owner: { __typename: 'Page', name: 'Night Shots' },
      permalink_url: `https://www.facebook.com/watch/?v=${WATCH_VIDEO_ID}`,
      publish_time: 1730003000,
      playable_duration_in_ms: 4000,
      videoDeliveryLegacyFields: {
        browser_native_hd_url: cdnUrl(cdn, 'fragmented.mp4'),
        browser_native_sd_url: cdnUrl(cdn, 'sample.mp4'),
      },
      videoDeliveryResponseFragment: {
        videoDeliveryResponseResult: { dash_manifests: [{ manifest_xml: facebookManifest(cdn, { av1Only: true }) }] },
      },
    },
  });
}

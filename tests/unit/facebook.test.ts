import { describe, expect, it } from 'vitest';
import { FACEBOOK_HINT, findFacebookVideos } from '../../src/lib/sites/facebook';
import { mergeVideos, parseResponseText } from '../../src/lib/sites/json';
import { emptyStats } from '../../src/lib/sites/types';
import { inspectStream, planStream } from '../../src/lib/streams/inspect';
import {
  cdnUrl,
  FEED_VIDEO_ID,
  feedDocument,
  facebookManifest,
  liveResponse,
  REEL_VIDEO_ID,
  reelResponse,
  STORY_VIDEO_ID,
  storyResponse,
} from '../fixtures/facebook';

const CDN = 'https://video-lhr8-1.xx.fbcdn.net';

describe('parseResponseText', () => {
  it('strips for(;;); and reads one JSON document per line', () => {
    const documents = parseResponseText(reelResponse(CDN));
    expect(documents).toHaveLength(2);
    expect(documents[1]).toMatchObject({ label: 'FBReelsRootQuery$defer$footer' });
  });

  it('counts broken documents that mentioned video fields', () => {
    const stats = emptyStats();
    expect(parseResponseText('{"ok":1}\n{"playable_url": broken', stats, FACEBOOK_HINT)).toEqual([{ ok: 1 }]);
    expect(stats.parseErrors).toBe(1);
  });
});

describe('findFacebookVideos', () => {
  it('finds a feed video with its manifest, file and post details', () => {
    const stats = emptyStats();
    const document = feedDocument(CDN);
    expect(FACEBOOK_HINT.test(JSON.stringify(document))).toBe(true);
    const [video, ...rest] = findFacebookVideos(document, stats);
    expect(rest).toEqual([]);
    expect(video).toMatchObject({
      site: 'facebook',
      id: FEED_VIDEO_ID,
      kind: 'video',
      files: [{ url: cdnUrl(CDN, 'sample.mp4'), quality: 'HD' }],
      author: 'Ada Lovelace',
      caption: 'Our launch video',
      publishedAt: '2024-10-27T03:33:20.000Z',
      postUrl: 'https://www.facebook.com/ada/posts/pfbid0123',
      duration: 4,
      width: 320,
      height: 180,
    });
    expect(video!.dashManifests).toEqual([facebookManifest(CDN)]);
    expect(stats).toMatchObject({ videoNodes: 1, withDash: 1, withFiles: 1, withHls: 0 });
    expect(stats.paths).toEqual(['node.comet_sections.content.story.attachments[].styles.attachment.media']);
  });

  it('finds a reel in a streamed GraphQL response and decodes its manifest', () => {
    const videos = parseResponseText(reelResponse(CDN)).flatMap((document) => findFacebookVideos(document));
    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({
      id: REEL_VIDEO_ID,
      kind: 'reel',
      author: 'Grace Hopper',
      caption: 'Reel caption',
      postUrl: `https://www.facebook.com/reel/${REEL_VIDEO_ID}`,
      duration: 4,
      files: [{ url: cdnUrl(CDN, 'sample.mp4'), quality: 'SD' }],
    });
    expect(videos[0]!.dashManifests).toEqual([facebookManifest(CDN)]);
  });

  it('marks story videos and reads the bucket owner', () => {
    const [video] = findFacebookVideos(JSON.parse(storyResponse(CDN)));
    expect(video).toMatchObject({ id: STORY_VIDEO_ID, kind: 'story', author: 'Alan Turing', dashManifests: [] });
    expect(video!.files).toHaveLength(1);
  });

  it('flags live broadcasts', () => {
    const [video] = findFacebookVideos(JSON.parse(liveResponse(CDN)));
    expect(video!.live).toBe(true);
  });

  it('merges the same video seen twice', () => {
    const feed = findFacebookVideos(feedDocument(CDN))[0]!;
    const merged = mergeVideos([{ ...feed, author: undefined, files: [] }, feed]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.author).toBe('Ada Lovelace');
    expect(merged[0]!.files).toHaveLength(1);
  });

  it('ignores documents without video nodes', () => {
    expect(findFacebookVideos({ data: { viewer: { name: 'x', items: [1, 2, { a: null }] } } })).toEqual([]);
  });
});

describe('Facebook manifests in the DASH planner', () => {
  const inline = async () => facebookManifest(CDN);

  it('offers H.264 before the higher-bitrate AV1', async () => {
    const info = await inspectStream('dash', 'https://www.facebook.com/ada/posts/pfbid0123', inline);
    expect(info.renditions.map((r) => r.label)).toEqual(['180p · 348 kbps · H.264', '180p · 448 kbps · AV1']);
  });

  it('plans whole-file tracks from absolute BaseURLs with their query strings intact', async () => {
    const plan = await planStream('dash', 'https://www.facebook.com/ada/posts/pfbid0123', '', inline);
    expect(plan.tracks).toEqual([
      { content: 'video', container: 'fmp4', segments: [{ url: cdnUrl(CDN, 'stream-0.mp4') }] },
      { content: 'audio', container: 'fmp4', segments: [{ url: cdnUrl(CDN, 'stream-3.mp4') }] },
    ]);
  });
});

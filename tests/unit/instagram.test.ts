import { describe, expect, it } from 'vitest';
import { candidateFromSiteVideo, displayTitle } from '../../src/lib/sites/candidate';
import { findInstagramVideos, INSTAGRAM_HINT } from '../../src/lib/sites/instagram';
import { parseResponseText } from '../../src/lib/sites/json';
import { adapterForHost } from '../../src/lib/sites/registry';
import { emptyStats } from '../../src/lib/sites/types';
import { validateSiteVideos } from '../../src/lib/sites/validate';
import { cdnUrl, facebookManifest } from '../fixtures/facebook';
import {
  CAROUSEL_FIRST_PK,
  CAROUSEL_LAST_PK,
  carouselDocument,
  POST_PK,
  postDocument,
  REEL_PK,
  reelResponse,
  STORY_PK,
  storyResponse,
} from '../fixtures/instagram';

const CDN = 'https://scontent-lhr8-1.cdninstagram.com';

describe('findInstagramVideos', () => {
  it('reads a post: files by size, the inline manifest, and post details', () => {
    const stats = emptyStats();
    const document = postDocument(CDN);
    expect(INSTAGRAM_HINT.test(JSON.stringify(document))).toBe(true);
    const [video, ...rest] = findInstagramVideos(document, stats);
    expect(rest).toEqual([]);
    expect(video).toMatchObject({
      site: 'instagram',
      id: POST_PK,
      kind: 'video',
      // One file per size, largest first; the repeated 180p URL is dropped.
      files: [
        { url: cdnUrl(CDN, 'sample.mp4'), quality: '180p' },
        { url: `${cdnUrl(CDN, 'sample.mp4')}&size=small`, quality: '108p' },
      ],
      author: 'ada.codes',
      caption: 'Morning run along the river',
      publishedAt: '2024-10-27T04:40:00.000Z',
      postUrl: 'https://www.instagram.com/p/DAbCdEfGhIj/',
      duration: 4,
      width: 320,
      height: 180,
    });
    expect(video!.dashManifests).toEqual([facebookManifest(CDN)]);
    expect(stats).toMatchObject({ videoNodes: 1, withDash: 1, withFiles: 1 });
    expect(stats.paths[0]).toContain('xig_polaris_media.if_not_gated_logged_out.items[]');
  });

  it('keeps one file per size, largest first', () => {
    const [video] = findInstagramVideos(postDocument(CDN));
    expect(video!.files.map((f) => f.quality)).toEqual(['180p', '108p']);
  });

  it('marks reels and links to them', () => {
    const [video] = parseResponseText(reelResponse(CDN), undefined, INSTAGRAM_HINT).flatMap((d) => findInstagramVideos(d));
    expect(video).toMatchObject({
      id: REEL_PK,
      kind: 'reel',
      author: 'grace.h',
      postUrl: 'https://www.instagram.com/reel/C0dEReEl/',
      dashManifests: [],
    });
  });

  it('reads a story tray: owner from the tray, position among its items', () => {
    const videos = findInstagramVideos(JSON.parse(storyResponse(CDN)));
    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({
      id: STORY_PK,
      kind: 'story',
      author: 'alan.t',
      postUrl: `https://www.instagram.com/stories/alan.t/${STORY_PK}/`,
      position: { index: 2, count: 2 },
    });
  });

  it('finds each video of a carousel, with the post’s caption and link', () => {
    const videos = findInstagramVideos(carouselDocument(CDN));
    expect(videos.map((v) => [v.id, v.position, v.caption, v.postUrl, v.dashManifests.length])).toEqual([
      [CAROUSEL_FIRST_PK, { index: 1, count: 3 }, 'Two clips and a photo', 'https://www.instagram.com/p/CaRoUsEl/', 0],
      [CAROUSEL_LAST_PK, { index: 3, count: 3 }, 'Two clips and a photo', 'https://www.instagram.com/p/CaRoUsEl/', 1],
    ]);
  });
});

describe('Instagram through the shared pipeline', () => {
  it('validates and becomes titled candidates', () => {
    const videos = validateSiteVideos(JSON.parse(JSON.stringify(findInstagramVideos(carouselDocument(CDN)))));
    expect(videos).toHaveLength(2);
    const [first, last] = videos.map((v) => candidateFromSiteVideo(v, 'https://www.instagram.com/p/CaRoUsEl/', 'Instagram'));
    expect([first!.kind, last!.kind]).toEqual(['progressive', 'dash']);
    expect(displayTitle(first!)).toBe('Two clips and a photo (1/3)');
    const story = candidateFromSiteVideo(findInstagramVideos(JSON.parse(storyResponse(CDN)))[0]!, 'https://www.instagram.com/stories/alan.t/', '');
    expect(displayTitle(story)).toBe('alan.t story (2/2)');
  });

  it('rejects post links on another site', () => {
    const [video] = findInstagramVideos(postDocument(CDN));
    const [cleaned] = validateSiteVideos([{ ...video, postUrl: 'https://www.facebook.com/x/' }]);
    expect(cleaned!.postUrl).toBeUndefined();
  });

  it('picks the adapter by host', () => {
    expect(adapterForHost('www.instagram.com')?.name).toBe('instagram');
    expect(adapterForHost('m.facebook.com')?.name).toBe('facebook');
    expect(adapterForHost('instagram.com.evil.test')).toBeUndefined();
    const instagram = adapterForHost('www.instagram.com')!;
    for (const path of ['/api/graphql', '/api/graphql/', '/graphql/query', '/api/v1/feed/reels_media/']) {
      expect(instagram.dataPath.test(path)).toBe(true);
    }
    expect(instagram.dataPath.test('/api/graphqlx')).toBe(false);
    expect(adapterForHost('www.facebook.com')!.dataPath.test('/api/graphql/')).toBe(true);
  });
});

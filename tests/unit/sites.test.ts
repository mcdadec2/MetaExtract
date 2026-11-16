import { describe, expect, it } from 'vitest';
import { isRangePiece } from '../../src/lib/classify';
import { buildSidecar } from '../../src/lib/sidecar';
import {
  candidateFromSiteVideo,
  displayTitle,
  fileChoices,
  mergeSiteCandidate,
  playableDefault,
} from '../../src/lib/sites/candidate';
import { findFacebookVideos } from '../../src/lib/sites/facebook';
import { buildReport, genericPath } from '../../src/lib/sites/report';
import { emptyStats, type SiteVideo } from '../../src/lib/sites/types';
import { validateSiteVideos, validateStats } from '../../src/lib/sites/validate';
import { cdnUrl, feedDocument, liveResponse, reelResponse, storyResponse } from '../fixtures/facebook';
import { parseResponseText } from '../../src/lib/sites/facebook';

const CDN = 'https://video-lhr8-1.xx.fbcdn.net';
const PAGE = 'https://www.facebook.com/';
const feed = () => findFacebookVideos(feedDocument(CDN))[0]!;
const reel = () => parseResponseText(reelResponse(CDN)).flatMap((d) => findFacebookVideos(d))[0]!;
const story = () => findFacebookVideos(JSON.parse(storyResponse(CDN)))[0]!;

describe('validateSiteVideos', () => {
  it('keeps what the extractor produces', () => {
    const videos = [feed(), reel(), story()];
    expect(validateSiteVideos(JSON.parse(JSON.stringify(videos)))).toEqual(videos);
  });

  it('drops forged or unplayable entries and bad fields', () => {
    const good = feed();
    expect(
      validateSiteVideos([
        null,
        { ...good, site: 'evil' },
        { ...good, id: '' },
        { ...good, dashManifests: [], dashUrls: [], hlsUrls: [], files: [] },
      ]),
    ).toEqual([]);
    const [cleaned] = validateSiteVideos([
      {
        ...good,
        files: [{ url: 'javascript:alert(1)' }, { url: cdnUrl(CDN, 'a.mp4'), quality: 'HD' }],
        dashManifests: ['not a manifest', good.dashManifests[0]],
        postUrl: 'https://evil.example/facebook.com/',
        publishedAt: 'yesterday',
        duration: -4,
      },
    ]);
    expect(cleaned!.files).toEqual([{ url: cdnUrl(CDN, 'a.mp4'), quality: 'HD' }]);
    expect(cleaned!.dashManifests).toEqual(good.dashManifests);
    expect(cleaned).toMatchObject({ postUrl: undefined, publishedAt: undefined, duration: undefined });
  });

  it('bounds stats', () => {
    expect(validateStats({ videoNodes: 3, parseErrors: -1, paths: ['a', 7], documents: { page: 2 } })).toMatchObject({
      videoNodes: 3,
      parseErrors: 0,
      paths: ['a'],
      documents: { page: 2 },
    });
    expect(validateStats('nope')).toEqual(emptyStats());
  });
});

describe('candidateFromSiteVideo', () => {
  it('uses the inline manifest, with single files as extra choices', () => {
    const candidate = candidateFromSiteVideo(feed(), PAGE, '(3) Facebook');
    expect(candidate).toMatchObject({
      kind: 'dash',
      source: 'site',
      url: 'https://www.facebook.com/ada/posts/pfbid0123',
      files: [{ url: cdnUrl(CDN, 'sample.mp4'), label: 'HD · single MP4 file' }],
      site: { name: 'facebook', videoId: '9001', kind: 'video', author: 'Ada Lovelace' },
    });
    expect(candidate.manifestText).toContain('<MPD');
  });

  it('falls back to the single file, and blocks live broadcasts', () => {
    expect(candidateFromSiteVideo(story(), PAGE, '')).toMatchObject({ kind: 'progressive', url: cdnUrl(CDN, 'sample.mp4') });
    const live = findFacebookVideos(JSON.parse(liveResponse(CDN)))[0]!;
    expect(candidateFromSiteVideo(live, PAGE, '').blocked).toBe('live');
  });

  it('upgrades a file-only entry when the manifest shows up later', () => {
    const { dashManifests, ...rest } = feed();
    const early = candidateFromSiteVideo({ ...rest, dashManifests: [], author: undefined } as SiteVideo, PAGE, '');
    expect(early.kind).toBe('progressive');
    const later = candidateFromSiteVideo({ ...rest, dashManifests }, PAGE, '');
    const merged = mergeSiteCandidate({ ...early, stream: { renditions: [], childUrls: [] } }, later);
    expect(merged).toMatchObject({ kind: 'dash', stream: undefined, site: { author: 'Ada Lovelace' } });
    expect(merged.manifestText).toBe(dashManifests[0]);
    // A repeat report changes nothing.
    expect(mergeSiteCandidate(merged, later)).toEqual(merged);
  });
});

describe('displayTitle', () => {
  it('prefers the title, then the caption, then the author', () => {
    const candidate = candidateFromSiteVideo(feed(), PAGE, '');
    expect(displayTitle(candidate)).toBe('Our launch video');
    expect(displayTitle({ ...candidate, site: { ...candidate.site!, caption: 'x '.repeat(50) } })).toMatch(/^(x ){29}x…$/);
    expect(displayTitle(candidateFromSiteVideo(story(), PAGE, ''))).toBe('Alan Turing story');
    expect(displayTitle({ ...candidate, site: undefined })).toBeUndefined();
  });
});

describe('buildSidecar for site videos', () => {
  it('records who posted it, the caption, time and kind', () => {
    const sidecar = buildSidecar(candidateFromSiteVideo(reel(), PAGE, '(3) Facebook'), new Date(0), { duration: 4 });
    expect(sidecar).toMatchObject({
      site: 'facebook.com',
      kind: 'reel',
      author: 'Grace Hopper',
      caption: 'Reel caption',
      title: null,
      publishedAt: '2024-10-27T03:50:00.000Z',
      postUrl: 'https://www.facebook.com/reel/9002',
      duration: 4,
    });
  });
});

describe('diagnostic report', () => {
  it('generalizes paths', () => {
    expect(genericPath('https://www.facebook.com/reel/123456789012345/?s=abc')).toBe('/reel/:id/');
    expect(genericPath('https://www.facebook.com/ada/posts/pfbid02k3J9xQwErTyUiOpAsDfGhJkL')).toBe('/ada/posts/:token');
  });

  it('holds no URLs, names or captions', () => {
    const candidates = [candidateFromSiteVideo(feed(), PAGE, 'Ada Lovelace | Facebook')];
    const report = buildReport({
      version: '0.1.0',
      browser: 'Chrome/150',
      pageUrl: 'https://www.facebook.com/ada/posts/pfbid0123',
      stats: { ...emptyStats(), videoNodes: 1, paths: ['story.attachments[].styles.attachment.media'] },
      candidates,
      jobs: [],
    });
    expect(report).toContain('"videoNodes": 1');
    expect(report).toContain('"inlineManifest": true');
    expect(report).not.toMatch(/https?:/);
    expect(report).not.toContain('Ada');
    expect(report).not.toContain('launch');
  });
});

describe('isRangePiece', () => {
  it('spots byte ranges in the URL', () => {
    expect(isRangePiece(`${cdnUrl(CDN, 'v.mp4')}&bytestart=0&byteend=1023`)).toBe(true);
    expect(isRangePiece(cdnUrl(CDN, 'v.mp4'))).toBe(false);
  });
});

describe('choosing a default that plays in QuickTime', () => {
  const stream = (label: string, warning?: string) => ({ id: label, label, warning });

  it('labels probed files with their codec and warns about the ones QuickTime may not play', () => {
    expect(
      fileChoices([
        { url: 'https://cdn.test/a.mp4', label: 'HD · single MP4 file', probed: true, videoCodec: 'avc1', audioCodec: 'mp4a' },
        { url: 'https://cdn.test/b.mp4', label: 'SD · single MP4 file', probed: true, videoCodec: 'vp09' },
        { url: 'https://cdn.test/c.mp4', label: 'SD · single MP4 file' },
      ]),
    ).toEqual([
      expect.objectContaining({ id: 'file:0', label: 'HD · single MP4 file · H.264', warning: undefined }),
      expect.objectContaining({ id: 'file:1', label: 'SD · single MP4 file · VP9', warning: expect.stringContaining('not in QuickTime') }),
      expect.objectContaining({ id: 'file:2', label: 'SD · single MP4 file', warning: undefined }),
    ]);
  });

  it('keeps stream qualities first when the best one plays everywhere', () => {
    const order = playableDefault([stream('1080p H.264'), stream('1080p AV1', 'av1')], [stream('HD file')]);
    expect(order.map((r) => r.id)).toEqual(['1080p H.264', '1080p AV1', 'HD file']);
  });

  it('puts single files first when the best stream quality may not play in QuickTime', () => {
    const order = playableDefault(
      [stream('1080p VP9', 'vp9'), stream('720p VP9', 'vp9')],
      [stream('HD file'), stream('SD VP9 file', 'vp9'), stream('SD file')],
    );
    expect(order.map((r) => r.id)).toEqual(['HD file', 'SD file', '1080p VP9', '720p VP9', 'SD VP9 file']);
    expect(playableDefault([stream('VP9', 'vp9')], []).map((r) => r.id)).toEqual(['VP9']);
  });
});

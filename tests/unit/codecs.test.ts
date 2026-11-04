import { describe, expect, it } from 'vitest';
import { codecInfo, playbackWarning, splitCodecs } from '../../src/lib/codecs';
import { playableFirst } from '../../src/lib/streams/types';

describe('codecs', () => {
  it('names codecs from sample entries and RFC 6381 strings', () => {
    expect(codecInfo('avc1.64001f')?.name).toBe('H.264');
    expect(codecInfo('hev1')?.name).toBe('HEVC');
    expect(codecInfo('av01.0.08M.08')?.name).toBe('AV1');
    expect(codecInfo('vp09.00.10.08')?.name).toBe('VP9');
    expect(codecInfo('mystery')).toBeUndefined();
  });

  it('splits a CODECS attribute into video and audio', () => {
    expect(splitCodecs('vp09.00.10.08, opus')).toEqual({
      video: expect.objectContaining({ name: 'VP9' }),
      audio: expect.objectContaining({ name: 'Opus' }),
    });
    expect(splitCodecs(undefined)).toEqual({});
  });

  it('warns about codecs QuickTime may not play', () => {
    expect(playbackWarning(codecInfo('vp09'))).toBe('VP9 video plays in Chrome and VLC, but not in QuickTime.');
    expect(playbackWarning(codecInfo('av01'))).toContain('M3 or later');
    expect(playbackWarning(codecInfo('avc1'))).toBeUndefined();
    expect(playbackWarning(codecInfo('hev1'))).toBeUndefined();
  });

  it('orders playable codecs first, then by bitrate; unknown codecs count as playable', () => {
    const items = [
      { id: 'vp9', codecs: 'vp09.00.10.08,mp4a.40.2', bw: 900 },
      { id: 'h264-low', codecs: 'avc1.4d401e,mp4a.40.2', bw: 300 },
      { id: 'av1', codecs: 'av01.0.08M.08', bw: 800 },
      { id: 'h264-high', codecs: 'avc1.64001f,mp4a.40.2', bw: 600 },
      { id: 'unknown', codecs: undefined, bw: 500 },
      { id: 'h264-opus', codecs: 'avc1.64001f,opus', bw: 700 },
    ];
    expect(playableFirst(items, (i) => i.codecs, (i) => i.bw).map((i) => i.id)).toEqual([
      'h264-high',
      'unknown',
      'h264-low',
      'av1',
      'vp9',
      'h264-opus',
    ]);
  });
});

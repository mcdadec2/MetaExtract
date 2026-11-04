/**
 * Codec names and how well Apple's players (QuickTime, Photos, iOS) handle
 * them. Chrome plays nearly everything, so sites may hand it VP9 or AV1
 * that QuickTime can't open; H.264 plays everywhere.
 */
export type Playback = 'everywhere' | 'newer-macs' | 'not-quicktime';

export interface CodecInfo {
  name: string;
  kind: 'video' | 'audio';
  playback: Playback;
}

const CODECS: Record<string, CodecInfo> = {
  avc1: { name: 'H.264', kind: 'video', playback: 'everywhere' },
  avc3: { name: 'H.264', kind: 'video', playback: 'everywhere' },
  // hev1 is rewritten to hvc1 when saving, which QuickTime plays.
  hvc1: { name: 'HEVC', kind: 'video', playback: 'everywhere' },
  hev1: { name: 'HEVC', kind: 'video', playback: 'everywhere' },
  // Apple decodes AV1 in hardware only from M3 / A17 Pro chips on.
  av01: { name: 'AV1', kind: 'video', playback: 'newer-macs' },
  vp09: { name: 'VP9', kind: 'video', playback: 'not-quicktime' },
  vp9: { name: 'VP9', kind: 'video', playback: 'not-quicktime' },
  vp08: { name: 'VP8', kind: 'video', playback: 'not-quicktime' },
  vp8: { name: 'VP8', kind: 'video', playback: 'not-quicktime' },
  mp4a: { name: 'AAC', kind: 'audio', playback: 'everywhere' },
  'ac-3': { name: 'Dolby Digital', kind: 'audio', playback: 'everywhere' },
  'ec-3': { name: 'Dolby Digital Plus', kind: 'audio', playback: 'everywhere' },
  opus: { name: 'Opus', kind: 'audio', playback: 'not-quicktime' },
  Opus: { name: 'Opus', kind: 'audio', playback: 'not-quicktime' },
  flac: { name: 'FLAC', kind: 'audio', playback: 'everywhere' },
  fLaC: { name: 'FLAC', kind: 'audio', playback: 'everywhere' },
};

/** Looks up a codec by sample entry type ('hev1') or RFC 6381 string ('avc1.64001f'). */
export function codecInfo(codec: string | undefined): CodecInfo | undefined {
  if (!codec) return undefined;
  return CODECS[codec.trim().split('.')[0]!];
}

/** Video and audio codecs from a manifest CODECS attribute ("avc1.64001f,mp4a.40.2"). */
export function splitCodecs(codecs: string | undefined): { video?: CodecInfo; audio?: CodecInfo } {
  const result: { video?: CodecInfo; audio?: CodecInfo } = {};
  for (const part of (codecs ?? '').split(',')) {
    const info = codecInfo(part);
    if (info) result[info.kind] ??= info;
  }
  return result;
}

/** Sort key: lower plays in more places. Unknown codecs rank with the best. */
export function playbackRank(info: CodecInfo | undefined): number {
  return info?.playback === 'not-quicktime' ? 2 : info?.playback === 'newer-macs' ? 1 : 0;
}

/** A short warning for codecs QuickTime may not play, for labels and notes. */
export function playbackWarning(info: CodecInfo | undefined): string | undefined {
  if (info?.playback === 'not-quicktime') {
    return `${info.name} ${info.kind} plays in Chrome and VLC, but not in QuickTime.`;
  }
  if (info?.playback === 'newer-macs') {
    return `${info.name} ${info.kind} plays in Chrome and VLC; QuickTime plays it only on Macs with AV1 hardware (M3 or later).`;
  }
  return undefined;
}

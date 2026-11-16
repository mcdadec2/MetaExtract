import { concat, Mp4Error, readHeader } from './box';
import { parseInit } from './init';

/** What a single MP4 file holds, read from its moov box alone. */
export interface Mp4Probe {
  /** Sample entry types, e.g. 'avc1', 'vp09', 'mp4a'. */
  videoCodec?: string;
  audioCodec?: string;
  /** Samples in moof/mdat fragments: QuickTime may refuse the file as it is. */
  fragmented: boolean;
  encrypted: boolean;
}

/** Reads `length` bytes at `offset`; may return fewer at the end of the file. */
export type ReadRange = (offset: number, length: number) => Promise<Uint8Array>;

const TOP_LEVEL = new Set(['ftyp', 'styp', 'moov', 'mdat', 'free', 'skip', 'wide', 'uuid', 'sidx', 'moof', 'mfra', 'meta', 'pdin']);
const MAX_MOOV = 32 * 1024 * 1024;
const MAX_HOPS = 8;

/**
 * Finds and reads a file's moov box, hopping from box header to box header
 * so large mdat boxes are skipped rather than downloaded. Returns undefined
 * when the file isn't an MP4 or has no moov where one should be.
 */
export async function probeMp4(read: ReadRange, headSize = 64 * 1024): Promise<Mp4Probe | undefined> {
  let chunk = { start: 0, bytes: await read(0, headSize) };
  /** Bytes at [offset, offset+length), reading more when they're not in hand. */
  const bytesAt = async (offset: number, length: number): Promise<Uint8Array> => {
    const end = chunk.start + chunk.bytes.length;
    if (offset >= chunk.start && offset + length <= end) {
      return chunk.bytes.subarray(offset - chunk.start, offset - chunk.start + length);
    }
    // Keep what we have when the request starts inside it (a moov cut off by the first read).
    if (offset >= chunk.start && offset < end) {
      const more = await read(end, offset + length - end);
      chunk = { start: chunk.start, bytes: concat([chunk.bytes, more]) };
    } else {
      chunk = { start: offset, bytes: await read(offset, Math.max(length, 16 * 1024)) };
    }
    return chunk.bytes.subarray(offset - chunk.start, Math.min(chunk.bytes.length, offset - chunk.start + length));
  };

  let offset = 0;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const header = readHeader(await bytesAt(offset, 16));
    if (!header || !TOP_LEVEL.has(header.type)) return undefined;
    if (header.type === 'moov') {
      if (header.size > MAX_MOOV) return undefined;
      const moov = await bytesAt(offset, header.size);
      if (moov.length < header.size) return undefined;
      try {
        const init = parseInit(moov.slice());
        return {
          videoCodec: init.tracks.find((t) => t.handler === 'vide')?.codec,
          audioCodec: init.tracks.find((t) => t.handler === 'soun')?.codec,
          fragmented: init.fragmented,
          encrypted: init.encrypted,
        };
      } catch (error) {
        if (error instanceof Mp4Error) return undefined;
        throw error;
      }
    }
    // A fragment before any moov, or an mdat running to the end: no moov to find.
    if (header.type === 'moof' || header.size === Infinity) return undefined;
    offset += header.size;
  }
  return undefined;
}

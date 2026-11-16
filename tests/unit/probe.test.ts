import { describe, expect, it } from 'vitest';
import { fetchRange } from '../../src/lib/engine/fetch';
import { probeMp4, type ReadRange } from '../../src/lib/mp4/probe';
import { fixtureBytes, fixtureFetch, ORIGIN } from './fixtures';

/** A ReadRange over a fixture, logging each read. */
function reader(path: string, log: [number, number][] = []): ReadRange {
  const bytes = fixtureBytes(`${ORIGIN}/${path}`);
  return async (offset, length) => {
    log.push([offset, length]);
    return bytes.slice(offset, offset + length);
  };
}

describe('probeMp4', () => {
  it('reads codecs from a file whose moov comes first', async () => {
    expect(await probeMp4(reader('media/sample.mp4'))).toEqual({
      videoCodec: 'avc1',
      audioCodec: 'mp4a',
      fragmented: false,
      encrypted: false,
    });
  });

  it('spots fragmented files', async () => {
    expect(await probeMp4(reader('media/fragmented.mp4'))).toMatchObject({ videoCodec: 'avc1', audioCodec: 'mp4a', fragmented: true });
    expect(await probeMp4(reader('streams/mix/stream-2.mp4'))).toMatchObject({ videoCodec: 'av01', audioCodec: undefined, fragmented: true });
  });

  it('hops over the mdat to a moov at the end, without reading the media', async () => {
    const log: [number, number][] = [];
    const probe = await probeMp4(reader('media/tiny.mp4', log), 64);
    expect(probe).toMatchObject({ videoCodec: 'avc1', fragmented: false });
    // ftyp (32) + free (8) + mdat (1874) = 1914: the second read starts at the moov.
    expect(log.map(([offset]) => offset)).toEqual([0, 1914]);
  });

  it('reads a moov cut off by the first read', async () => {
    const log: [number, number][] = [];
    expect(await probeMp4(reader('media/sample.mp4', log), 100)).toMatchObject({ videoCodec: 'avc1' });
    expect(log).toHaveLength(2);
  });

  it('gives up on things that are not MP4', async () => {
    expect(await probeMp4(reader('video.html'))).toBeUndefined();
    expect(await probeMp4(async () => new Uint8Array(0))).toBeUndefined();
  });
});

describe('fetchRange', () => {
  const signal = new AbortController().signal;
  const url = `${ORIGIN}/media/sample.mp4`;

  it('reads the requested bytes', async () => {
    const bytes = await fetchRange(fixtureFetch(), url, 100, 50, signal);
    expect(bytes).toEqual(fixtureBytes(url).slice(100, 150));
  });

  it('stops early when the server ignores Range, and refuses later offsets', async () => {
    const base = fixtureFetch();
    let pulled = 0;
    const noRanges = (async (input: RequestInfo | URL) => {
      const whole = new Uint8Array(await (await base(input)).arrayBuffer());
      // Serve the whole file in 1 KB pieces, counting how many get read.
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          const start = pulled++ * 1024;
          if (start >= whole.length) controller.close();
          else controller.enqueue(whole.slice(start, start + 1024));
        },
      });
      return new Response(body, { status: 200 });
    }) as typeof fetch;
    expect(await fetchRange(noRanges, url, 0, 2000, signal)).toEqual(fixtureBytes(url).slice(0, 2000));
    expect(pulled).toBeLessThan(5);
    await expect(fetchRange(noRanges, url, 5000, 100, signal)).rejects.toThrow('range requests');
  });
});

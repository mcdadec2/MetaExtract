import { describe, expect, it } from 'vitest';
import { children, concat, descend, makeBox, payload, readBoxes, type Box } from '../../src/lib/mp4/box';
import {
  buildHvcc,
  parseHvcc,
  quickTimeFriendlyStsd,
  sampleEntryTypes,
  splitNalUnits,
} from '../../src/lib/mp4/codec-config';
import { FragmentCollector } from '../../src/lib/mp4/collector';
import { mergeTracks, type MergeInput } from '../../src/lib/mp4/merge';
import { fixtureBytes, ORIGIN } from './fixtures';
import { hasFfprobe, packets, probe } from './media-check';
import { MemoryFile } from './memory-file';

const MIX = `${ORIGIN}/streams/mix`;
const VISUAL_FIELDS = 78;

async function collect(bytes: Uint8Array): Promise<MergeInput> {
  const file = new MemoryFile();
  const collector = new FragmentCollector(file);
  collector.startResource();
  await collector.push(bytes);
  collector.end();
  return { init: collector.init!, fragments: collector.fragments, read: (o, l) => file.read(o, l) };
}

function stsdOf(trak: Uint8Array): Uint8Array {
  const stsd = descend(trak, readBoxes(trak)[0]!, ['mdia', 'minf', 'stbl', 'stsd'])!;
  return trak.slice(stsd.start, stsd.start + stsd.size);
}

/** The config box (avcC/hvcC) inside an stsd's first sample entry. */
function configOf(stsd: Uint8Array): { entry: Box; config: Box } {
  const entry = children(stsd, readBoxes(stsd)[0]!, 8)[0]!;
  const config = children(stsd, entry, VISUAL_FIELDS).find((b) => b.type === 'avcC' || b.type === 'hvcC')!;
  return { entry, config };
}

/** Rebuilds an stsd with its first entry renamed and its config replaced. */
function withConfig(stsd: Uint8Array, type: string, config: Uint8Array): Uint8Array {
  const { entry, config: old } = configOf(stsd);
  const fields = stsd.slice(payload(entry), payload(entry) + VISUAL_FIELDS);
  const rest = children(stsd, entry, VISUAL_FIELDS).map((b) => (b.start === old.start ? config : stsd.slice(b.start, b.start + b.size)));
  return makeBox('stsd', stsd.slice(payload(readBoxes(stsd)[0]!), payload(readBoxes(stsd)[0]!) + 8), makeBox(type, fields, ...rest));
}

function hvccArrays(stsd: Uint8Array) {
  const { config } = configOf(stsd);
  return parseHvcc(stsd.slice(payload(config), config.start + config.size)).arrays.map((a) => [a.type, a.complete, a.units.length]);
}

describe('quickTimeFriendlyStsd', () => {
  it('turns hev1 into hvc1 and marks VPS/SPS/PPS complete', async () => {
    const input = await collect(fixtureBytes(`${MIX}/stream-1.mp4`));
    const stsd = stsdOf(input.init.tracks[0]!.trak);
    expect(sampleEntryTypes(stsd)).toEqual(['hev1']);
    expect(hvccArrays(stsd)).toEqual([[32, false, 1], [33, false, 1], [34, false, 1], [39, false, 1]]);
    const fixed = quickTimeFriendlyStsd(stsd);
    expect(sampleEntryTypes(fixed)).toEqual(['hvc1']);
    expect(hvccArrays(fixed)).toEqual([[32, true, 1], [33, true, 1], [34, true, 1], [39, false, 1]]);
  });

  it('takes HEVC parameter sets from the first keyframe when the config lacks them', async () => {
    const input = await collect(fixtureBytes(`${MIX}/stream-1.mp4`));
    const stsd = stsdOf(input.init.tracks[0]!.trak);
    const { config } = configOf(stsd);
    const { fields, arrays } = parseHvcc(stsd.slice(payload(config), config.start + config.size));
    const stripped = withConfig(stsd, 'hev1', buildHvcc(fields, arrays.filter((a) => a.type === 39)));
    const fragment = input.fragments[0]!;
    // The first sample starts right after the first mdat's header.
    const firstSample = await input.read(fragment.offset + fragment.moofSize + 8, 4096);

    // Without the samples there is nothing to fill in: left as it was.
    expect(quickTimeFriendlyStsd(stripped)).toEqual(stripped);
    const fixed = quickTimeFriendlyStsd(stripped, firstSample);
    expect(sampleEntryTypes(fixed)).toEqual(['hvc1']);
    expect(hvccArrays(fixed)).toEqual([[32, true, 1], [33, true, 1], [34, true, 1], [39, false, 1]]);
    // Same parameter sets as the original config.
    const original = parseHvcc(stsd.slice(payload(config), config.start + config.size)).arrays;
    const { config: newConfig } = configOf(fixed);
    const restored = parseHvcc(fixed.slice(payload(newConfig), newConfig.start + newConfig.size)).arrays;
    for (const type of [32, 33, 34]) {
      expect(restored.find((a) => a.type === type)!.units).toEqual(original.find((a) => a.type === type)!.units);
    }
  });

  it('turns avc3 into avc1, taking SPS/PPS from the first keyframe', async () => {
    const input = await collect(fixtureBytes(`${MIX}/stream-0.mp4`));
    const stsd = stsdOf(input.init.tracks[0]!.trak);
    const { config } = configOf(stsd);
    const avcc = stsd.slice(payload(config), config.start + config.size);
    // Pull SPS and PPS out of the config, as an avc3 stream would ship them in-band.
    const sps = avcc.slice(8, 8 + ((avcc[6]! << 8) | avcc[7]!));
    const ppsAt = 8 + sps.length + 1;
    const pps = avcc.slice(ppsAt + 2, ppsAt + 2 + ((avcc[ppsAt]! << 8) | avcc[ppsAt + 1]!));
    const emptyAvcc = makeBox('avcC', avcc.slice(0, 5), Uint8Array.of(0xe0, 0), avcc.slice(ppsAt + 2 + pps.length));
    const stripped = withConfig(stsd, 'avc3', emptyAvcc);
    const lengthPrefixed = (unit: Uint8Array) => concat([Uint8Array.of(0, 0, 0, unit.length), unit]);
    const firstSample = concat([lengthPrefixed(sps), lengthPrefixed(pps), lengthPrefixed(Uint8Array.of(0x65, 0x88, 0x84))]);
    expect(splitNalUnits(firstSample, 4).map((unit) => unit[0]! & 0x1f)).toEqual([7, 8, 5]);

    const fixed = quickTimeFriendlyStsd(stripped, firstSample);
    expect(sampleEntryTypes(fixed)).toEqual(['avc1']);
    expect(configOf(fixed).config.size).toBe(config.size);
    expect(fixed).toEqual(stsd); // byte-for-byte the original avc1 entry
  });

  it('leaves other codecs alone', async () => {
    const input = await collect(fixtureBytes(`${MIX}/stream-2.mp4`));
    const stsd = stsdOf(input.init.tracks[0]!.trak);
    expect(sampleEntryTypes(stsd)).toEqual(['av01']);
    expect(quickTimeFriendlyStsd(stsd)).toEqual(stsd);
  });
});

describe('mergeTracks with HEVC', () => {
  it.skipIf(!hasFfprobe)('saves hev1 video as hvc1, with every packet unchanged', async () => {
    const video = fixtureBytes(`${MIX}/stream-1.mp4`);
    const audio = fixtureBytes(`${MIX}/stream-3.mp4`);
    const out = new MemoryFile();
    const result = await mergeTracks([await collect(video), await collect(audio)], out);
    expect(result.tracks).toEqual([
      { handler: 'vide', codec: 'hvc1' },
      { handler: 'soun', codec: 'mp4a' },
    ]);
    const media = probe(out.bytes());
    expect(media.streams.map((s) => s.codec_name)).toEqual(['hevc', 'aac']);
    expect(media.decodeErrors).toBe('');
    expect(packets(out.bytes(), 'v:0')).toEqual(packets(video, 'v:0'));
  });
});

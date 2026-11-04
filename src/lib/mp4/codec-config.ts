import { children, makeBox, payload, readBoxes, type Box } from './box';

/**
 * QuickTime only plays H.264 and HEVC whose sample entries carry the
 * parameter sets (SPS, PPS, and VPS for HEVC) in their configuration box,
 * tagged 'avc1' / 'hvc1'. Streams often use 'avc3' / 'hev1', which allow
 * the parameter sets to live only inside the video samples; QuickTime then
 * refuses the video ("contains some media which isn't compatible") and
 * plays just the audio. This rewrites such entries the way
 * `ffmpeg -tag:v hvc1` does, without touching the samples.
 */

/** Visual sample entries have 78 bytes of fields between the box header and their child boxes. */
const VISUAL_FIELDS = 78;

const HEVC_VPS = 32;
const HEVC_SPS = 33;
const HEVC_PPS = 34;
const AVC_SPS = 7;
const AVC_PPS = 8;

function u16(data: Uint8Array, at: number): number {
  return (data[at]! << 8) | data[at + 1]!;
}

function u16Bytes(value: number): Uint8Array {
  return Uint8Array.of(value >> 8, value & 255);
}

/** Splits a length-prefixed sample into NAL units. Stops quietly at anything malformed. */
export function splitNalUnits(sample: Uint8Array, lengthSize: number): Uint8Array[] {
  const units: Uint8Array[] = [];
  let at = 0;
  while (at + lengthSize <= sample.length) {
    let length = 0;
    for (let i = 0; i < lengthSize; i++) length = length * 256 + sample[at + i]!;
    at += lengthSize;
    if (length === 0 || at + length > sample.length) break;
    units.push(sample.subarray(at, at + length));
    at += length;
  }
  return units;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function unique(units: Uint8Array[]): Uint8Array[] {
  return units.filter((unit, i) => units.findIndex((other) => sameBytes(other, unit)) === i);
}

export interface HvccArray {
  complete: boolean;
  type: number;
  units: Uint8Array[];
}

/** hvcC payload: 22 bytes of fields, then arrays of NAL units by type. */
export function parseHvcc(data: Uint8Array): { fields: Uint8Array; arrays: HvccArray[] } {
  const arrays: HvccArray[] = [];
  let at = 23;
  for (let n = 0; n < data[22]!; n++) {
    const units: Uint8Array[] = [];
    const head = data[at]!;
    const count = u16(data, at + 1);
    at += 3;
    for (let i = 0; i < count; i++) {
      const length = u16(data, at);
      units.push(data.slice(at + 2, at + 2 + length));
      at += 2 + length;
    }
    arrays.push({ complete: (head & 0x80) !== 0, type: head & 0x3f, units });
  }
  return { fields: data.slice(0, 22), arrays };
}

export function buildHvcc(fields: Uint8Array, arrays: HvccArray[]): Uint8Array {
  const parts: Uint8Array[] = [fields, Uint8Array.of(arrays.length)];
  for (const array of arrays) {
    parts.push(Uint8Array.of((array.complete ? 0x80 : 0) | array.type), u16Bytes(array.units.length));
    for (const unit of array.units) parts.push(u16Bytes(unit.length), unit);
  }
  return makeBox('hvcC', ...parts);
}

/** Returns a complete hvcC, or undefined if the parameter sets can't be found. */
function completeHvcc(data: Uint8Array, firstSample: Uint8Array | undefined): Uint8Array | undefined {
  const { fields, arrays } = parseHvcc(data);
  const inBand = firstSample ? splitNalUnits(firstSample, (fields[21]! & 3) + 1) : [];
  const parameterSets: HvccArray[] = [];
  for (const type of [HEVC_VPS, HEVC_SPS, HEVC_PPS]) {
    const existing = arrays.find((array) => array.type === type && array.units.length > 0);
    const units = existing?.units ?? unique(inBand.filter((unit) => ((unit[0]! >> 1) & 0x3f) === type));
    if (units.length === 0) return undefined;
    parameterSets.push({ complete: true, type, units });
  }
  const others = arrays.filter((array) => ![HEVC_VPS, HEVC_SPS, HEVC_PPS].includes(array.type));
  return buildHvcc(fields, [...parameterSets, ...others]);
}

/** avcC payload: 5 bytes of fields, SPS list, PPS list, then optional extension bytes. */
function completeAvcc(data: Uint8Array, firstSample: Uint8Array | undefined): Uint8Array | undefined {
  const lengthSize = (data[4]! & 3) + 1;
  let at = 5;
  const readList = (count: number) => {
    const units: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
      const length = u16(data, at);
      units.push(data.slice(at + 2, at + 2 + length));
      at += 2 + length;
    }
    return units;
  };
  let sps = readList(data[at++]! & 0x1f);
  let pps = readList(data[at++]!);
  const extension = data.slice(at);
  if (sps.length > 0 && pps.length > 0) return makeBox('avcC', data);

  const inBand = firstSample ? splitNalUnits(firstSample, lengthSize) : [];
  if (sps.length === 0) sps = unique(inBand.filter((unit) => (unit[0]! & 0x1f) === AVC_SPS));
  if (pps.length === 0) pps = unique(inBand.filter((unit) => (unit[0]! & 0x1f) === AVC_PPS));
  if (sps.length === 0 || pps.length === 0) return undefined;
  const fields = data.slice(0, 5);
  // Profile, compatibility and level come from the SPS when the config left them blank.
  if (fields[1] === 0) fields.set(sps[0]!.subarray(1, 4), 1);
  const parts: Uint8Array[] = [fields, Uint8Array.of(0xe0 | sps.length)];
  for (const unit of sps) parts.push(u16Bytes(unit.length), unit);
  parts.push(Uint8Array.of(pps.length));
  for (const unit of pps) parts.push(u16Bytes(unit.length), unit);
  return makeBox('avcC', ...parts, extension);
}

const REWRITES: Record<string, { tag: string; config: string; complete: typeof completeAvcc }> = {
  avc1: { tag: 'avc1', config: 'avcC', complete: completeAvcc },
  avc3: { tag: 'avc1', config: 'avcC', complete: completeAvcc },
  hvc1: { tag: 'hvc1', config: 'hvcC', complete: completeHvcc },
  hev1: { tag: 'hvc1', config: 'hvcC', complete: completeHvcc },
};

function rewriteEntry(stsd: Uint8Array, entry: Box, firstSample: Uint8Array | undefined): Uint8Array {
  const original = stsd.slice(entry.start, entry.start + entry.size);
  const rewrite = REWRITES[entry.type];
  if (!rewrite) return original;
  const boxes = children(stsd, entry, VISUAL_FIELDS);
  const config = boxes.find((box) => box.type === rewrite.config);
  if (!config) return original;
  const completed = rewrite.complete(stsd.slice(payload(config), config.start + config.size), firstSample);
  // Without the parameter sets QuickTime can't play it either way; leave it as it was.
  if (!completed) return original;
  const fields = stsd.slice(payload(entry), payload(entry) + VISUAL_FIELDS);
  const rest = boxes.map((box) => (box === config ? completed : stsd.slice(box.start, box.start + box.size)));
  return makeBox(rewrite.tag, fields, ...rest);
}

/**
 * Rewrites an stsd box so H.264/HEVC entries are 'avc1'/'hvc1' with their
 * parameter sets in the config, taking them from `firstSample` (the
 * track's first keyframe) when the config lacks them. Other entries are
 * copied unchanged.
 */
export function quickTimeFriendlyStsd(stsd: Uint8Array, firstSample?: Uint8Array): Uint8Array {
  const [box] = readBoxes(stsd);
  const header = stsd.slice(payload(box!), payload(box!) + 8); // version, flags, entry count
  const entries = children(stsd, box!, 8).map((entry) => rewriteEntry(stsd, entry, firstSample));
  return makeBox('stsd', header, ...entries);
}

/** The sample entry types in an stsd box, e.g. ['hvc1']. */
export function sampleEntryTypes(stsd: Uint8Array): string[] {
  const [box] = readBoxes(stsd);
  return children(stsd, box!, 8).map((entry) => entry.type);
}

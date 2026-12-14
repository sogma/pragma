// A WAV's waveform read as its bytes arrive, so a file of any length costs
// one pass and a few chunks of memory, never a whole decode. Integer PCM of
// 8 to 32 bits and 32 or 64-bit float, in the plain or the extensible header;
// anything else is left to the browser's decoder.
import { createPeakBuilder, type Waveform } from "../../src/protocol/waveform.ts";

export interface WavLayout {
  float: boolean;
  bits: number;
  channels: number;
  sampleRate: number;
  /** Where the samples start, in bytes. */
  dataOffset: number;
  /** The samples' bytes, or undefined where the header leaves it open. */
  dataBytes: number | undefined;
}

// The header's chunks sit ahead of the samples; past this many bytes without
// both `fmt ` and `data`, the file is no WAV this reads.
const HEADER_REACH = 4 * 1024 * 1024;

const tag = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));

/** The layout a WAV's opening bytes give: undefined while more are needed,
 * null for one this can't read. */
export function readWavLayout(head: Uint8Array): WavLayout | undefined | null {
  if (head.byteLength < 12) return undefined;
  if (tag(head, 0) !== "RIFF" || tag(head, 8) !== "WAVE") return null;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  let format: Omit<WavLayout, "dataOffset" | "dataBytes"> | undefined;
  let at = 12;
  while (at + 8 <= head.byteLength) {
    const id = tag(head, at);
    const size = view.getUint32(at + 4, true);
    if (id === "data") {
      if (!format) return null;
      const open = size === 0 || size === 0xffffffff;
      return { ...format, dataOffset: at + 8, dataBytes: open ? undefined : size };
    }
    if (id === "fmt ") {
      if (at + 8 + Math.min(size, 26) > head.byteLength) return undefined;
      const code = view.getUint16(at + 8, true);
      const channels = view.getUint16(at + 10, true);
      const sampleRate = view.getUint32(at + 12, true);
      const bits = view.getUint16(at + 22, true);
      // The extensible header names its encoding in the first two bytes of its sub-format.
      const encoding = code === 0xfffe && size >= 26 ? view.getUint16(at + 32, true) : code;
      const float = encoding === 3;
      const readable = float ? bits === 32 || bits === 64 : encoding === 1 && [8, 16, 24, 32].includes(bits);
      if (!readable || channels < 1 || sampleRate < 1) return null;
      format = { float, bits, channels, sampleRate };
    }
    // Chunks are word-aligned: an odd size is padded by a byte.
    at += 8 + size + (size % 2);
  }
  return head.byteLength >= HEADER_REACH ? null : undefined;
}

function sampleReader(layout: WavLayout): (view: DataView, at: number) => number {
  if (layout.float) {
    return layout.bits === 64 ? (view, at) => view.getFloat64(at, true) : (view, at) => view.getFloat32(at, true);
  }
  switch (layout.bits) {
    case 8:
      return (view, at) => (view.getUint8(at) - 128) / 128;
    case 16:
      return (view, at) => view.getInt16(at, true) / 32768;
    case 24:
      return (view, at) => ((view.getUint8(at + 2) << 24) | (view.getUint16(at, true) << 8)) / 2147483648;
    default:
      return (view, at) => view.getInt32(at, true) / 2147483648;
  }
}

/** The waveform of the WAV whose bytes `chunks` yields in order, `fileSize`
 * standing in for a data size its header leaves open. Null for a file this
 * can't read, which the caller hands to the browser's decoder instead. */
export async function wavPeaks(chunks: AsyncIterable<Uint8Array>, fileSize: number): Promise<Waveform | null> {
  let head: Uint8Array = new Uint8Array(0);
  let layout: WavLayout | undefined | null;
  let builder: ReturnType<typeof createPeakBuilder> | undefined;
  let read: ((view: DataView, at: number) => number) | undefined;
  let frameBytes = 0;
  let pending: Uint8Array = new Uint8Array(0);

  function take(bytes: Uint8Array): void {
    if (!builder || !read || !layout) return;
    const joined = pending.byteLength ? concat(pending, bytes) : bytes;
    const frames = Math.floor(joined.byteLength / frameBytes);
    const view = new DataView(joined.buffer, joined.byteOffset, joined.byteLength);
    const planar = Array.from({ length: layout.channels }, () => new Float32Array(frames));
    const step = layout.bits / 8;
    for (let frame = 0; frame < frames; frame++) {
      const start = frame * frameBytes;
      for (let channel = 0; channel < layout.channels; channel++) {
        (planar[channel] as Float32Array)[frame] = read(view, start + channel * step);
      }
    }
    builder.add(planar, frames);
    pending = joined.slice(frames * frameBytes);
  }

  for await (const chunk of chunks) {
    if (layout) {
      take(chunk);
      continue;
    }
    head = concat(head, chunk);
    layout = readWavLayout(head);
    if (layout === null) return null;
    if (layout === undefined) continue;
    frameBytes = (layout.bits / 8) * layout.channels;
    const dataBytes = layout.dataBytes ?? Math.max(0, fileSize - layout.dataOffset);
    builder = createPeakBuilder(layout.channels, Math.floor(dataBytes / frameBytes), layout.sampleRate);
    read = sampleReader(layout);
    take(head.subarray(layout.dataOffset));
  }
  return builder ? builder.finish() : null;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const joined = new Uint8Array(a.byteLength + b.byteLength);
  joined.set(a);
  joined.set(b, a.byteLength);
  return joined;
}

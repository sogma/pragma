// An audio file's codec, length, rate, depth, channels and bitrate, read out
// of its header for the file's info: an `<audio>` element gives only the
// length, and only for a codec the browser plays.
//
// Reads chunks, boxes, frames and pages through a positional byte reader and
// jumps over everything else: a recording can run to gigabytes, a cover
// picture to megabytes, and an M4A may keep its index at the end.
import type { AudioFormatResponse } from "../protocol/api.ts";
import { audioMediaTypeForPath, type SpaceAudioMediaType } from "../protocol/types.ts";
import { type ByteReader, withHeaderReader } from "./headerReader.ts";
import { type Box, boxAt, boxesIn, boxPath, childBox, ISO_AUDIO_CODECS, UnreadableVideoFormat } from "./videoFormat.ts";

export class UnreadableAudioFormat extends Error {
  constructor(mediaType: string, detail: string) {
    super(`Could not read the format of an ${mediaType} file: ${detail}`);
    this.name = "UnreadableAudioFormat";
  }
}

type AudioFormat = AudioFormatResponse;

const positive = (value: number | null): number | null =>
  value !== null && Number.isFinite(value) && value > 0 ? value : null;

function bitrateOf(bytes: number, seconds: number | null): number | null {
  return seconds && seconds > 0 && bytes > 0 ? Math.round((bytes * 8) / seconds) : null;
}

// ID3v2 tags ahead of the audio, any number of them: a 10-byte header whose
// size is synchsafe (seven bits a byte), and a 10-byte footer when its flag
// says so.
async function afterId3(read: ByteReader): Promise<number> {
  let at = 0;
  for (;;) {
    const head = await read(at, 10);
    if (head.length < 10 || head.toString("latin1", 0, 3) !== "ID3" || head.subarray(6).some((b) => b & 0x80)) {
      return at;
    }
    at += 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]) + (head[5] & 0x10 ? 10 : 0);
  }
}

// An ID3v1 tag is the file's last 128 bytes, opening with "TAG".
async function id3v1Size(read: ByteReader, fileSize: number): Promise<number> {
  if (fileSize < 128) return 0;
  return (await read(fileSize - 128, 3)).toString("latin1") === "TAG" ? 128 : 0;
}

const SYNC_WINDOW = 64 * 1024;
const SYNC_CHAIN = 3;

// The first frame header that two more of the same stream follow, as far as
// the stream has room: one matching successor still turns up inside the
// repetitive data of another format. A frame of unknown length (MPEG's free
// format) is taken only at the stream's start.
async function firstFrame<F extends { length: number }>(
  read: ByteReader,
  from: number,
  end: number,
  parse: (bytes: Buffer, at: number) => F | undefined,
  same: (a: F, b: F) => boolean,
): Promise<{ offset: number; frame: F } | undefined> {
  const window = await read(from, Math.max(0, Math.min(SYNC_WINDOW, end - from)));
  const headerAt = async (offset: number) =>
    offset + 8 <= from + window.length ? parse(window, offset - from) : parse(await read(offset, 8), 0);
  for (let at = 0; at < window.length; at++) {
    const frame = parse(window, at);
    if (!frame || (frame.length === 0 && at > 0)) continue;
    let chained = true;
    for (let n = 1, current = frame, offset = from + at; n < SYNC_CHAIN && frame.length > 0; n++) {
      offset += current.length;
      if (offset + 4 > end) {
        chained = offset <= end;
        break;
      }
      const following = await headerAt(offset);
      if (!following?.length || !same(frame, following)) {
        chained = false;
        break;
      }
      current = following;
    }
    if (chained) return { offset: from + at, frame };
  }
  return undefined;
}

// ---- WAV: RIFF chunks, and RF64's for files past 4 GB ----

const WAVE_FORMS = new Set(["RIFF", "RF64", "BW64"]);
const UNSIZED = 0xffffffff;
const WAVE_EXTENSIBLE = 0xfffe;
const WAVE_CODECS: Record<number, string> = {
  1: "PCM",
  2: "ADPCM",
  3: "PCM",
  6: "A-law",
  7: "mu-law",
  17: "ADPCM",
  80: "MP2",
  85: "MP3",
};
// Integer and float PCM and the two G.711 laws store whole samples, so their
// length counts sample frames and their bits per sample are a depth.
const WAVE_SAMPLED = new Set([1, 3, 6, 7]);

async function wave(read: ByteReader, fileSize: number): Promise<AudioFormat> {
  const head = await read(0, 12);
  if (head.length < 12 || !WAVE_FORMS.has(head.toString("latin1", 0, 4)) || head.toString("latin1", 8, 12) !== "WAVE") {
    throw new UnreadableAudioFormat("audio/wav", "not a RIFF WAVE file");
  }
  let fmt: Buffer | undefined;
  let dataSize: number | undefined;
  let largeDataSize: number | undefined;
  for (let at = 12; at + 8 <= fileSize && !(fmt && dataSize !== undefined); ) {
    const chunk = await read(at, 8);
    if (chunk.length < 8) break;
    const id = chunk.toString("latin1", 0, 4);
    const body = at + 8;
    let size = chunk.readUInt32LE(4);
    if (id === "fmt ") {
      const want = Math.min(size, 40);
      const bytes = await read(body, want);
      if (bytes.length < want) break;
      fmt = bytes;
    } else if (id === "ds64") {
      const sizes = await read(body, 16);
      if (sizes.length === 16) largeDataSize = Number(sizes.readBigUInt64LE(8));
    } else if (id === "data") {
      if (size === UNSIZED && largeDataSize !== undefined) size = largeDataSize;
      // A streaming writer leaves the size 0 or all ones, and an interrupted
      // one claims more than it wrote: the data then runs to the file's end.
      const rest = fileSize - body;
      if (size === 0 || size === UNSIZED || size > rest) size = rest;
      dataSize = size;
    }
    at = body + size + (size % 2);
  }
  if (!fmt || fmt.length < 16) throw new UnreadableAudioFormat("audio/wav", "no format chunk");

  let tag = fmt.readUInt16LE(0);
  let bits = fmt.readUInt16LE(14);
  // The extensible form gives the valid bits within each sample's container,
  // and the real format tag as its sub-format GUID's first two bytes.
  if (tag === WAVE_EXTENSIBLE && fmt.length >= 26) {
    bits = fmt.readUInt16LE(18) || bits;
    tag = fmt.readUInt16LE(24);
  }
  const sampleRate = fmt.readUInt32LE(4);
  const byteRate = fmt.readUInt32LE(8);
  const blockAlign = fmt.readUInt16LE(12);
  const sampled = WAVE_SAMPLED.has(tag);
  let duration: number | null = null;
  if (dataSize !== undefined && sampled && blockAlign && sampleRate) {
    duration = Math.floor(dataSize / blockAlign) / sampleRate;
  } else if (dataSize !== undefined && byteRate) duration = dataSize / byteRate;
  return {
    codec: WAVE_CODECS[tag] ?? null,
    duration: positive(duration),
    sampleRate: positive(sampleRate),
    bitDepth: sampled ? positive(bits) : null,
    channels: positive(fmt.readUInt16LE(2)),
    bitrate: positive(byteRate * 8),
  };
}

// ---- FLAC ----

// STREAMINFO's packed fields from its tenth byte: 20 bits of sample rate, 3
// of channels less one, 5 of bits per sample less one, 36 of total samples,
// where 0 means the encoder didn't know.
function streamInfo(info: Buffer): AudioFormat & { bitDepth: number; channels: number } {
  const packed = info.readBigUInt64BE(10);
  const sampleRate = Number(packed >> 44n);
  const samples = Number(packed & 0xfffffffffn);
  return {
    codec: "FLAC",
    duration: sampleRate && samples ? samples / sampleRate : null,
    sampleRate: positive(sampleRate),
    bitDepth: Number((packed >> 36n) & 0x1fn) + 1,
    channels: Number((packed >> 41n) & 0x7n) + 1,
    bitrate: null,
  };
}

async function flac(read: ByteReader, fileSize: number): Promise<AudioFormat> {
  const start = await afterId3(read);
  const head = await read(start, 8 + 34);
  if (head.length < 42 || head.toString("latin1", 0, 4) !== "fLaC" || (head[4] & 0x7f) !== 0) {
    throw new UnreadableAudioFormat("audio/flac", "no STREAMINFO block");
  }
  const format = streamInfo(head.subarray(8));
  // The frames start after the metadata block flagged last; each block is
  // jumped by its length.
  let at = start + 4;
  for (let last = false; !last; ) {
    const block = await read(at, 4);
    if (block.length < 4) return format;
    last = (block[0] & 0x80) !== 0;
    at += 4 + block.readUIntBE(1, 3);
  }
  return { ...format, bitrate: bitrateOf(fileSize - at, format.duration) };
}

// ---- MP3: MPEG audio frames ----

interface MpegFrame {
  length: number;
  mpeg1: boolean;
  layer: number;
  bitrate: number;
  sampleRate: number;
  samples: number;
  channels: number;
}

// Kilobits per second by bitrate index: MPEG-1's layers I, II and III, then
// MPEG-2's and 2.5's layer I and its layers II and III, which share a table.
const MPEG1_KBPS = [
  [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
];
const MPEG2_KBPS = [
  [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];
// Layers I and II are other codecs than layer III, though a file may carry
// either under an .mp3 name.
const MPEG_LAYER_CODECS: Record<number, string> = { 1: "MP1", 2: "MP2", 3: "MP3" };

// Eleven sync bits, then version (MPEG-2.5, reserved, 2, 1), layer
// (reserved, III, II, I), a CRC flag, bitrate and sample rate indexes, a
// padding bit and, in the next byte, the channel mode (3 is mono).
function mpegFrame(bytes: Buffer, at: number): MpegFrame | undefined {
  if (at + 4 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1] & 0xe0) !== 0xe0) return undefined;
  const version = (bytes[at + 1] >> 3) & 3;
  const layerBits = (bytes[at + 1] >> 1) & 3;
  const rateIndex = bytes[at + 2] >> 4;
  const sampleIndex = (bytes[at + 2] >> 2) & 3;
  if (version === 1 || layerBits === 0 || rateIndex === 15 || sampleIndex === 3) return undefined;
  const mpeg1 = version === 3;
  const layer = 4 - layerBits;
  const sampleRate = [44_100, 48_000, 32_000][sampleIndex] / (mpeg1 ? 1 : version === 2 ? 2 : 4);
  const bitrate = (mpeg1 ? MPEG1_KBPS : MPEG2_KBPS)[layer - 1][rateIndex] * 1000;
  const samples = layer === 1 ? 384 : layer === 3 && !mpeg1 ? 576 : 1152;
  const padding = (bytes[at + 2] >> 1) & 1;
  let length = 0;
  if (bitrate && layer === 1) length = (Math.floor((12 * bitrate) / sampleRate) + padding) * 4;
  else if (bitrate) length = Math.floor(((samples / 8) * bitrate) / sampleRate) + padding;
  return { length, mpeg1, layer, bitrate, sampleRate, samples, channels: bytes[at + 3] >> 6 === 3 ? 1 : 2 };
}

const sameMpegStream = (a: MpegFrame, b: MpegFrame) =>
  a.mpeg1 === b.mpeg1 && a.layer === b.layer && a.sampleRate === b.sampleRate;

// A Xing header (Info from a constant-rate encoder) sits in the first frame
// past the side information: 32 bytes for MPEG-1 stereo, 17 for MPEG-1 mono
// or MPEG-2 stereo, 9 for MPEG-2 mono, two more after a CRC. A VBRI header
// sits 32 bytes in whatever the mode. Either counts the frames and bytes.
function vbrHeader(head: Buffer, frame: MpegFrame): { frames: number; bytes: number } | undefined {
  const side = frame.mpeg1 ? (frame.channels === 1 ? 17 : 32) : frame.channels === 1 ? 9 : 17;
  for (const at of [4 + side, 6 + side]) {
    const tag = head.toString("latin1", at, at + 4);
    if ((tag !== "Xing" && tag !== "Info") || at + 16 > head.length) continue;
    const flags = head.readUInt32BE(at + 4);
    return {
      frames: flags & 1 ? head.readUInt32BE(at + 8) : 0,
      bytes: flags & 2 ? head.readUInt32BE(at + (flags & 1 ? 12 : 8)) : 0,
    };
  }
  if (head.length >= 54 && head.toString("latin1", 36, 40) === "VBRI") {
    return { bytes: head.readUInt32BE(46), frames: head.readUInt32BE(50) };
  }
  return undefined;
}

// Without a frame count the stream is taken as constant-rate: its bytes over
// the first frame's bitrate, the estimate a variable-rate file without a
// header gets anywhere.
async function mpegAudio(read: ByteReader, fileSize: number): Promise<AudioFormat> {
  const start = await afterId3(read);
  const end = fileSize - (await id3v1Size(read, fileSize));
  const found = await firstFrame(read, start, end, mpegFrame, sameMpegStream);
  if (!found) throw new UnreadableAudioFormat("audio/mpeg", "no MPEG audio frame");
  const { offset, frame } = found;
  const vbr = vbrHeader(await read(offset, 64), frame);
  const bytes = vbr?.bytes || end - offset;
  let duration: number | null = null;
  if (vbr?.frames) duration = (vbr.frames * frame.samples) / frame.sampleRate;
  else if (frame.bitrate) duration = (bytes * 8) / frame.bitrate;
  return {
    codec: MPEG_LAYER_CODECS[frame.layer],
    duration: positive(duration),
    sampleRate: frame.sampleRate,
    bitDepth: null,
    channels: frame.channels,
    bitrate: vbr?.frames ? bitrateOf(bytes, duration) : positive(frame.bitrate),
  };
}

// ---- AAC: an ADTS stream ----

interface AdtsFrame {
  length: number;
  sampleRate: number;
  channels: number | null;
  blocks: number;
}

const ADTS_RATES = [96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8000, 7350];

// Twelve sync bits, an MPEG version bit, a layer of 0 and a CRC flag; then
// profile, sampling frequency index, channel configuration (0 leaves it to
// the stream, 7 is 7.1), the frame's length with its header, and the count
// of raw blocks less one, each 1024 samples.
function adtsFrame(bytes: Buffer, at: number): AdtsFrame | undefined {
  if (at + 7 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1] & 0xf6) !== 0xf0) return undefined;
  const sampleRate = ADTS_RATES[(bytes[at + 2] >> 2) & 0xf];
  const length = ((bytes[at + 3] & 3) << 11) | (bytes[at + 4] << 3) | (bytes[at + 5] >> 5);
  if (!sampleRate || length < 7) return undefined;
  const config = ((bytes[at + 2] & 1) << 2) | (bytes[at + 3] >> 6);
  return { length, sampleRate, channels: config === 7 ? 8 : config || null, blocks: (bytes[at + 6] & 3) + 1 };
}

const WALK_CHUNK = 64 * 1024;
const WALK_LIMIT = 2 * 1024 * 1024;

// ADTS has no index or frame count, so the frames are counted through the
// first 2 MB in 64 KB reads and the rest extrapolated by bytes: frame sizes
// hold near a constant average, and a long file stays a bounded read. A
// header that doesn't parse ends the stream where it stands.
async function adts(read: ByteReader, fileSize: number): Promise<AudioFormat> {
  const start = await afterId3(read);
  const end = fileSize - (await id3v1Size(read, fileSize));
  const found = await firstFrame(
    read,
    start,
    end,
    adtsFrame,
    (a, b) => a.sampleRate === b.sampleRate && a.channels === b.channels,
  );
  if (!found) throw new UnreadableAudioFormat("audio/aac", "no ADTS frame");
  const { offset, frame } = found;
  let at = offset;
  let blocks = 0;
  let cut = false;
  let chunk: Buffer = Buffer.alloc(0);
  let chunkAt = offset;
  while (at < end) {
    if (at - offset >= WALK_LIMIT) {
      cut = true;
      break;
    }
    if (at + 7 > chunkAt + chunk.length) {
      chunkAt = at;
      chunk = await read(at, Math.min(WALK_CHUNK, end - at));
    }
    const next = adtsFrame(chunk, at - chunkAt);
    if (!next) break;
    blocks += next.blocks;
    at += next.length;
  }
  const walked = Math.min(at, end) - offset;
  const seconds = (blocks * 1024) / frame.sampleRate;
  return {
    codec: "AAC",
    duration: positive(cut ? (seconds * (end - offset)) / walked : seconds),
    sampleRate: frame.sampleRate,
    bitDepth: null,
    channels: frame.channels,
    bitrate: bitrateOf(walked, seconds),
  };
}

// ---- M4A: ISO base media ----

const MAX_ENTRY = 64 * 1024;
// An mp4a entry whose decoder configuration names MPEG-1 or MPEG-2 audio
// carries MP3, not AAC.
const MP3_OBJECT_TYPES = new Set([0x69, 0x6b]);
// These PCM codes name their depth, and QuickTime leaves the entry's sample
// size at 16 beside them.
const PCM_CODE_BITS: Record<string, number> = { in24: 24, in32: 32, fl32: 32, fl64: 64 };

// mvhd and mdhd open alike: version and flags, two dates of 32 bits (64 in
// version 1), the timescale and the length; a length of all ones is unknown.
async function timing(read: ByteReader, box: Box | undefined): Promise<{ timescale: number; duration: number | null }> {
  const head = box ? await read(box.payload, 32) : Buffer.alloc(0);
  const v1 = head[0] === 1;
  if (head.length < (v1 ? 32 : 20)) return { timescale: 0, duration: null };
  const timescale = head.readUInt32BE(v1 ? 20 : 12);
  const length = v1 ? head.readBigUInt64BE(24) : BigInt(head.readUInt32BE(16));
  const unknown = length === (v1 ? 0xffffffffffffffffn : 0xffffffffn);
  return { timescale, duration: timescale && length && !unknown ? Number(length) / timescale : null };
}

// A codec's configuration box follows the entry's fixed fields, or sits in
// QuickTime's "wave" box there.
function configBox(bytes: Buffer, from: number, type: string): Buffer | undefined {
  for (const child of boxesIn(bytes, from)) {
    if (child.type === type) return child.payload;
    const inner = child.type === "wave" ? configBox(child.payload, 0, type) : undefined;
    if (inner) return inner;
  }
  return undefined;
}

// An ES descriptor (tag 3) wraps a decoder configuration (tag 4): object
// type, stream type, buffer size, then the maximum and average bitrates. A
// descriptor's length takes one to four bytes of seven bits each.
function decoderConfig(esds: Buffer): { objectType: number; avgBitrate: number } | undefined {
  let at = 4;
  const descriptor = () => {
    const tag = esds[at++];
    let length = 0;
    for (let i = 0; i < 4 && at < esds.length; i++) {
      const byte = esds[at++];
      length = (length << 7) | (byte & 0x7f);
      if (!(byte & 0x80)) break;
    }
    return { tag, length };
  };
  if (descriptor().tag !== 3 || at + 3 > esds.length) return undefined;
  const flags = esds[at + 2];
  at += 3;
  if (flags & 0x80) at += 2;
  if (flags & 0x40) at += 1 + (esds[at] ?? 0);
  if (flags & 0x20) at += 2;
  if (at >= esds.length || descriptor().tag !== 4 || at + 13 > esds.length) return undefined;
  return { objectType: esds[at], avgBitrate: esds.readUInt32BE(at + 9) };
}

// An audio sample entry's fixed fields: channels at 16, sample size at 18,
// the rate as 16.16 at 24, which a rate past 65535 Hz can't fill. QuickTime's
// version 1 adds 16 bytes ahead of the child boxes, ISO's adds none, so both
// places are tried; version 2 keeps a double rate at 32, channels at 40 and
// bits at 48, with its children at 64.
function soundEntry(type: string, fields: Buffer): Omit<AudioFormat, "duration"> {
  if (fields.length < 28) throw new UnreadableAudioFormat("audio/mp4", "a cut-off sample description");
  const version = fields.readUInt16BE(8);
  const v2 = version === 2 && fields.length >= 64;
  const config = (child: string) =>
    v2 ? configBox(fields, 64, child) : (version === 1 && configBox(fields, 44, child)) || configBox(fields, 28, child);
  let codec = ISO_AUDIO_CODECS[type] ?? type.trim();
  let channels = v2 ? fields.readUInt32BE(40) : fields.readUInt16BE(16);
  let sampleRate = v2 ? fields.readDoubleBE(32) : fields.readUInt32BE(24) / 65536;
  let bitDepth: number | null = null;
  let bitrate: number | null = null;
  if (codec === "PCM") bitDepth = PCM_CODE_BITS[type] ?? (v2 ? fields.readUInt32BE(48) : fields.readUInt16BE(18));
  const esds = type === "mp4a" ? config("esds") : undefined;
  const decoder = esds && decoderConfig(esds);
  if (decoder) {
    if (MP3_OBJECT_TYPES.has(decoder.objectType)) codec = "MP3";
    bitrate = positive(decoder.avgBitrate);
  }
  // ALAC's magic cookie: frame length, a version byte, then the bit depth,
  // three tuning bytes, channels, a run length, the largest frame, an average
  // bitrate and the sample rate in full. Encoders fill that average with the
  // uncompressed rate or 0, so the bitrate is measured instead.
  const cookie = type === "alac" ? config("alac") : undefined;
  if (cookie && cookie.length >= 28) {
    bitDepth = cookie[9];
    channels = cookie[13];
    sampleRate = cookie.readUInt32BE(24);
  }
  const dfLa = type === "fLaC" ? config("dfLa") : undefined;
  if (dfLa && dfLa.length >= 8 + 18) {
    const info = streamInfo(dfLa.subarray(8));
    bitDepth = info.bitDepth;
    channels = info.channels;
    sampleRate = info.sampleRate ?? sampleRate;
  }
  if (type === "Opus") sampleRate = 48_000;
  return {
    codec,
    sampleRate: positive(sampleRate),
    bitDepth: positive(bitDepth),
    channels: channels > 0 && channels <= 64 ? channels : null,
    bitrate,
  };
}

async function mediaDataSize(read: ByteReader, fileSize: number): Promise<number> {
  let size = 0;
  for (let offset = 0; offset < fileSize; ) {
    const box = await boxAt(read, offset, fileSize);
    if (!box) break;
    if (box.type === "mdat") size += box.end - box.payload;
    offset = box.end;
  }
  return size;
}

// The movie's length is the one a player shows, after any edit trimming the
// encoder's priming samples; the track's own stands in where it has none, and
// its timescale is the sample rate where the entry can't hold it.
async function isoSound(read: ByteReader, fileSize: number): Promise<AudioFormat> {
  const moov = await childBox(read, { type: "", payload: 0, end: fileSize }, "moov");
  if (!moov) throw new UnreadableAudioFormat("audio/mp4", "no movie header");
  for (let offset = moov.payload; offset < moov.end; ) {
    const trak = await boxAt(read, offset, moov.end);
    if (!trak) break;
    offset = trak.end;
    const mdia = trak.type === "trak" ? await childBox(read, trak, "mdia") : undefined;
    const hdlr = mdia && (await childBox(read, mdia, "hdlr"));
    // Version and flags and a predefined field come ahead of the handler type.
    if (!mdia || !hdlr || (await read(hdlr.payload + 8, 4)).toString("latin1") !== "soun") continue;
    const stsd = await boxPath(read, mdia, ["minf", "stbl", "stsd"]);
    const entry = stsd && (await boxAt(read, stsd.payload + 8, stsd.end));
    if (!entry) throw new UnreadableAudioFormat("audio/mp4", "no sample description");
    const format = soundEntry(entry.type, await read(entry.payload, Math.min(entry.end - entry.payload, MAX_ENTRY)));
    const track = await timing(read, await childBox(read, mdia, "mdhd"));
    const duration = (await timing(read, await childBox(read, moov, "mvhd"))).duration ?? track.duration;
    return {
      ...format,
      duration,
      sampleRate: format.sampleRate ?? positive(track.timescale),
      bitrate: format.bitrate ?? bitrateOf(await mediaDataSize(read, fileSize), duration),
    };
  }
  throw new UnreadableAudioFormat("audio/mp4", "no audio track");
}

async function isoAudio(read: ByteReader, fileSize: number): Promise<AudioFormat> {
  try {
    return await isoSound(read, fileSize);
  } catch (error) {
    // The box walker is the video reader's, and its error names video.
    if (error instanceof UnreadableVideoFormat) throw new UnreadableAudioFormat("audio/mp4", "a malformed box");
    throw error;
  }
}

// ---- Ogg: Vorbis, Opus or FLAC in pages ----

// A page header: capture pattern, version 0, flags, the granule position (-1
// where no packet ends on the page), the stream's serial, a sequence number,
// a CRC, then a segment table whose lacing values sum to the body's size.
function oggPage(bytes: Buffer, at: number): { granule: bigint; serial: number; size: number } | undefined {
  if (at + 27 > bytes.length || bytes.toString("latin1", at, at + 4) !== "OggS" || bytes[at + 4] !== 0) {
    return undefined;
  }
  const segments = bytes[at + 26];
  if (at + 27 + segments > bytes.length) return undefined;
  let size = 27 + segments;
  for (let i = 0; i < segments; i++) size += bytes[at + 27 + i];
  return { granule: bytes.readBigInt64LE(at + 6), serial: bytes.readUInt32LE(at + 14), size };
}

const OGG_PAGE_HEADER = 27 + 255;
// The largest page is 27 + 255 + 255 * 255 bytes, so the last page starts
// within this much of the file's end.
const OGG_TAIL = 64 * 1024;

interface OggStream {
  format: AudioFormat;
  granuleRate: number;
  preSkip: number;
}

// A stream's first packet names its codec: Vorbis's identification header,
// OpusHead, or FLAC's mapping header wrapping a STREAMINFO block. Opus always
// decodes at 48 kHz, the rate its granule counts in; the rate in its header
// is only the source's.
function oggStream(packet: Buffer): OggStream | undefined {
  const none = { codec: null, duration: null, sampleRate: null, bitDepth: null, channels: null, bitrate: null };
  if (packet.length >= 30 && packet[0] === 1 && packet.toString("latin1", 1, 7) === "vorbis") {
    const sampleRate = packet.readUInt32LE(12);
    const nominal = packet.readInt32LE(20);
    const format = { ...none, codec: "Vorbis", sampleRate: positive(sampleRate), bitrate: positive(nominal) };
    return { format: { ...format, channels: positive(packet[11]) }, granuleRate: sampleRate, preSkip: 0 };
  }
  if (packet.length >= 19 && packet.toString("latin1", 0, 8) === "OpusHead") {
    const format = { ...none, codec: "Opus", sampleRate: 48_000, channels: positive(packet[9]) };
    return { format, granuleRate: 48_000, preSkip: packet.readUInt16LE(10) };
  }
  if (packet.length >= 51 && packet[0] === 0x7f && packet.toString("latin1", 1, 5) === "FLAC") {
    const format = streamInfo(packet.subarray(17));
    return { format: { ...format, duration: null }, granuleRate: format.sampleRate ?? 0, preSkip: 0 };
  }
  return undefined;
}

// The stream's last page carries its final granule position, a count of
// samples; a page of another stream, or a match inside a page's data, is
// passed over by its serial.
async function lastGranule(read: ByteReader, fileSize: number, serial: number): Promise<bigint | null> {
  const from = Math.max(0, fileSize - OGG_TAIL);
  const tail = await read(from, fileSize - from);
  for (let at = tail.lastIndexOf("OggS"); at >= 0; at = at > 0 ? tail.lastIndexOf("OggS", at - 1) : -1) {
    const page = oggPage(tail, at);
    if (page?.serial === serial && page.granule >= 0n) return page.granule;
  }
  return null;
}

// Header packets fill pages of granule 0 or -1 ahead of the audio, the
// comment packet sometimes with megabytes of cover art; the first page with a
// positive granule starts the audio the bitrate counts.
async function oggAudioStart(read: ByteReader, fileSize: number, serial: number): Promise<number> {
  let at = 0;
  for (let pages = 0; pages < 256 && at < fileSize; pages++) {
    const page = oggPage(await read(at, OGG_PAGE_HEADER), 0);
    if (!page || (page.serial === serial && page.granule > 0n)) break;
    at += page.size;
  }
  return Math.min(at, fileSize);
}

async function ogg(read: ByteReader, fileSize: number): Promise<AudioFormat> {
  const head = await read(0, OGG_PAGE_HEADER + 64);
  const page = oggPage(head, 0);
  if (!page) throw new UnreadableAudioFormat("audio/ogg", "not an Ogg stream");
  const stream = oggStream(head.subarray(27 + head[26], page.size));
  if (!stream) throw new UnreadableAudioFormat("audio/ogg", "no Vorbis, Opus or FLAC stream");
  const granule = await lastGranule(read, fileSize, page.serial);
  const samples = granule === null ? 0 : Number(granule) - stream.preSkip;
  const duration = stream.granuleRate && samples > 0 ? samples / stream.granuleRate : null;
  const audioBytes = duration ? fileSize - (await oggAudioStart(read, fileSize, page.serial)) : 0;
  return { ...stream.format, duration, bitrate: bitrateOf(audioBytes, duration) ?? stream.format.bitrate };
}

/** Everything the header says of one of the audio types a space can hold.
 * Throws when the bytes aren't that type or stop before its essentials; a
 * fact the header doesn't give is null. */
export async function readAudioHeader(
  mediaType: SpaceAudioMediaType,
  read: ByteReader,
  fileSize: number,
): Promise<AudioFormatResponse> {
  switch (mediaType) {
    case "audio/wav":
      return wave(read, fileSize);
    case "audio/flac":
      return flac(read, fileSize);
    case "audio/mpeg":
      return mpegAudio(read, fileSize);
    case "audio/aac":
      return adts(read, fileSize);
    case "audio/mp4":
      return isoAudio(read, fileSize);
    case "audio/ogg":
      return ogg(read, fileSize);
    default:
      throw new UnreadableAudioFormat(mediaType, "not a format this reads");
  }
}

// What a header gives none of, for a file whose header won't read: its
// waveform is still kept, and it plays if the browser decodes it.
const NO_AUDIO_FORMAT: AudioFormatResponse = {
  codec: null,
  duration: null,
  sampleRate: null,
  bitDepth: null,
  channels: null,
  bitrate: null,
};

/** An audio file's header facts, or none of them where it won't read. */
export async function audioFormatOf(filePath: string): Promise<AudioFormatResponse> {
  const mediaType = audioMediaTypeForPath(filePath);
  if (!mediaType) return NO_AUDIO_FORMAT;
  return withHeaderReader(filePath, (read, size) => readAudioHeader(mediaType, read, size)).catch(
    () => NO_AUDIO_FORMAT,
  );
}

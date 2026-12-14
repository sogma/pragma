import { describe, expect, it } from "vitest";
import type { SpaceAudioMediaType } from "../../src/protocol/types.ts";
import { readAudioHeader, UnreadableAudioFormat } from "../../src/server/audioFormat.ts";
import { countingReader } from "../support/countingReader.ts";
import { box } from "../support/videoFixtures.ts";

const readAs = (mediaType: SpaceAudioMediaType, bytes: Buffer) =>
  readAudioHeader(mediaType, countingReader(bytes), bytes.length);

const refuses = (mediaType: SpaceAudioMediaType, bytes: Buffer) =>
  expect(readAs(mediaType, bytes)).rejects.toThrow(UnreadableAudioFormat);

const uint32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};

/** An ID3v2 tag of `size` bytes past its header, the size synchsafe. */
function id3(size: number, footer = false): Buffer {
  const head = Buffer.alloc(10);
  head.write("ID3", 0, "latin1");
  head[3] = 4;
  head[5] = footer ? 0x10 : 0;
  for (let i = 0; i < 4; i++) head[6 + i] = (size >> (21 - 7 * i)) & 0x7f;
  const tail = Buffer.alloc(footer ? 10 : 0);
  if (footer) tail.write("3DI", 0, "latin1");
  return Buffer.concat([head, Buffer.alloc(size), tail]);
}

// ---- WAV ----

function riffChunk(id: string, body: Buffer, sizeField = body.length): Buffer {
  const head = Buffer.alloc(8);
  head.write(id, 0, "latin1");
  head.writeUInt32LE(sizeField, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
}

/** A format chunk; given a sub-format, the extensible form carrying it,
 * with `bits` valid in a sample `container` bits wide. */
function fmtChunk({
  tag = 1,
  channels = 2,
  rate = 44_100,
  bits = 16,
  container: wide = undefined as number | undefined,
  subFormat = undefined as number | undefined,
} = {}): Buffer {
  const container = wide ?? bits;
  const body = Buffer.alloc(subFormat === undefined ? 16 : 40);
  const blockAlign = (channels * container) / 8;
  body.writeUInt16LE(subFormat === undefined ? tag : 0xfffe, 0);
  body.writeUInt16LE(channels, 2);
  body.writeUInt32LE(rate, 4);
  body.writeUInt32LE(rate * blockAlign, 8);
  body.writeUInt16LE(blockAlign, 12);
  body.writeUInt16LE(container, 14);
  if (subFormat !== undefined) {
    body.writeUInt16LE(22, 16);
    body.writeUInt16LE(bits, 18);
    body.writeUInt16LE(subFormat, 24);
    Buffer.from("000000001000800000aa00389b71", "hex").copy(body, 26);
  }
  return riffChunk("fmt ", body);
}

function wav(chunks: Buffer[], form = "RIFF"): Buffer {
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write(form, 0, "latin1");
  head.writeUInt32LE(form === "RIFF" ? body.length + 4 : 0xffffffff, 4);
  head.write("WAVE", 8, "latin1");
  return Buffer.concat([head, body]);
}

describe("readAudioHeader: WAV", () => {
  it("reads 16-bit stereo PCM past an odd-sized chunk, its length from the data chunk", async () => {
    const bytes = wav([
      riffChunk("JUNK", Buffer.alloc(27)),
      fmtChunk(),
      riffChunk("data", Buffer.alloc(44_100 * 4 * 2)),
    ]);
    expect(await readAs("audio/wav", bytes)).toEqual({
      codec: "PCM",
      duration: 2,
      sampleRate: 44_100,
      bitDepth: 16,
      channels: 2,
      bitrate: 1_411_200,
    });
  });

  it("calls float samples PCM too, with their 32 or 64 bits as the depth", async () => {
    const float32 = wav([
      fmtChunk({ tag: 3, channels: 1, rate: 48_000, bits: 32 }),
      riffChunk("data", Buffer.alloc(96_000)),
    ]);
    expect(await readAs("audio/wav", float32)).toMatchObject({
      codec: "PCM",
      duration: 0.5,
      bitDepth: 32,
      channels: 1,
    });
    const float64 = wav([
      fmtChunk({ tag: 3, channels: 1, rate: 48_000, bits: 64 }),
      riffChunk("data", Buffer.alloc(0)),
    ]);
    expect((await readAs("audio/wav", float64)).bitDepth).toBe(64);
  });

  it("reads the extensible form's sub-format and its valid bits rather than the container's", async () => {
    const pcm = fmtChunk({ channels: 6, rate: 48_000, bits: 24, container: 32, subFormat: 1 });
    expect(await readAs("audio/wav", wav([pcm, riffChunk("data", Buffer.alloc(48_000 * 24))]))).toEqual({
      codec: "PCM",
      duration: 1,
      sampleRate: 48_000,
      bitDepth: 24,
      channels: 6,
      bitrate: 48_000 * 24 * 8,
    });
    const float = fmtChunk({ channels: 2, rate: 48_000, bits: 32, subFormat: 3 });
    expect(await readAs("audio/wav", wav([float, riffChunk("data", Buffer.alloc(0))]))).toMatchObject({
      codec: "PCM",
      bitDepth: 32,
    });
  });

  // A streaming writer can't go back to fill in the size, and an interrupted
  // one claims bytes it never wrote: the data runs to the end of the file.
  it("takes the data to the file's end where its size is 0, all ones, or more than the file holds", async () => {
    for (const sizeField of [0, 0xffffffff, 1_000_000]) {
      const bytes = wav([fmtChunk(), riffChunk("data", Buffer.alloc(17_640), sizeField)]);
      expect((await readAs("audio/wav", bytes)).duration, `size ${sizeField}`).toBeCloseTo(0.1, 9);
    }
  });

  it("reads an RF64 file's data size from its ds64 chunk", async () => {
    const ds64 = Buffer.alloc(28);
    ds64.writeBigUInt64LE(8820n, 8);
    const bytes = wav(
      [riffChunk("ds64", ds64), fmtChunk(), riffChunk("data", Buffer.alloc(17_640), 0xffffffff)],
      "RF64",
    );
    expect((await readAs("audio/wav", bytes)).duration).toBeCloseTo(0.05, 9);
  });

  it("jumps a long chunk ahead of the format rather than reading it", async () => {
    const bytes = wav([
      riffChunk("LIST", Buffer.alloc(3_000_000)),
      fmtChunk(),
      riffChunk("data", Buffer.alloc(176_400)),
    ]);
    const read = countingReader(bytes);
    expect((await readAudioHeader("audio/wav", read, bytes.length)).duration).toBe(1);
    expect(read.requested).toBeLessThan(200);
  });

  it("refuses bytes that aren't RIFF WAVE, or stop inside the format chunk", async () => {
    await refuses("audio/wav", Buffer.from("RIFX\0\0\0\0WAVEfmt "));
    await refuses("audio/wav", wav([fmtChunk(), riffChunk("data", Buffer.alloc(400))]).subarray(0, 30));
  });
});

// ---- FLAC ----

function metadataBlock(type: number, body: Buffer, last = false): Buffer {
  const head = Buffer.alloc(4);
  head[0] = (last ? 0x80 : 0) | type;
  head.writeUIntBE(body.length, 1, 3);
  return Buffer.concat([head, body]);
}

function streamInfo({ rate = 44_100, channels = 2, bits = 16, samples = 441_000 } = {}): Buffer {
  const body = Buffer.alloc(34);
  const packed = (BigInt(rate) << 44n) | (BigInt(channels - 1) << 41n) | (BigInt(bits - 1) << 36n) | BigInt(samples);
  body.writeBigUInt64BE(packed, 10);
  return body;
}

function flacFile(info: Parameters<typeof streamInfo>[0], { picture = 0, audio = 0 } = {}): Buffer {
  return Buffer.concat([
    Buffer.from("fLaC", "latin1"),
    metadataBlock(0, streamInfo(info)),
    metadataBlock(6, Buffer.alloc(picture)),
    metadataBlock(1, Buffer.alloc(100), true),
    Buffer.alloc(audio),
  ]);
}

describe("readAudioHeader: FLAC", () => {
  it("reads STREAMINFO past an ID3v2 tag, and the bitrate over the frames after a cover picture", async () => {
    const bytes = Buffer.concat([
      id3(3000, true),
      flacFile({ bits: 24, samples: 441_000 }, { picture: 1_000_000, audio: 120_000 }),
    ]);
    const read = countingReader(bytes);
    expect(await readAudioHeader("audio/flac", read, bytes.length)).toEqual({
      codec: "FLAC",
      duration: 10,
      sampleRate: 44_100,
      bitDepth: 24,
      channels: 2,
      bitrate: 96_000,
    });
    expect(read.requested).toBeLessThan(500);
  });

  it("leaves the length and bitrate unknown where the encoder didn't count the samples", async () => {
    expect(await readAs("audio/flac", flacFile({ samples: 0, channels: 1 }, { audio: 1000 }))).toMatchObject({
      duration: null,
      bitrate: null,
      channels: 1,
    });
  });

  it("refuses a stream that doesn't open with STREAMINFO, or stops inside it", async () => {
    await refuses("audio/flac", Buffer.concat([Buffer.from("fLaC", "latin1"), metadataBlock(4, Buffer.alloc(40))]));
    await refuses("audio/flac", flacFile({}).subarray(0, 30));
    await refuses("audio/flac", Buffer.from("OggS and more bytes than a header takes, then some more of them"));
  });
});

// ---- MP3 ----

// MPEG-1 Layer III at 128 kbps, 44.1 kHz, stereo: 417 bytes a frame.
const MPEG1_LAYER3 = [0xff, 0xfb, 0x90, 0x00];
// MPEG-2 Layer III at 64 kbps, 22.05 kHz, mono: 208 bytes a frame.
const MPEG2_LAYER3_MONO = [0xff, 0xf3, 0x80, 0xc0];
// MPEG-1 Layer II at 128 kbps, 44.1 kHz.
const MPEG1_LAYER2 = [0xff, 0xfd, 0x80, 0x00];

function mpegFrame(header = MPEG1_LAYER3, length = 417): Buffer {
  const frame = Buffer.alloc(length);
  Buffer.from(header).copy(frame);
  return frame;
}

const mpegFrames = (count: number, header = MPEG1_LAYER3, length = 417) =>
  Buffer.concat(Array.from({ length: count }, () => mpegFrame(header, length)));

/** A first frame carrying a Xing (or Info) header `at` its offset. */
function xingFrame({ header = MPEG1_LAYER3, length = 417, at = 36, frames = 0, bytes = 0 }): Buffer {
  const frame = mpegFrame(header, length);
  frame.write("Xing", at, "latin1");
  frame.writeUInt32BE((frames ? 1 : 0) | (bytes ? 2 : 0), at + 4);
  if (frames) frame.writeUInt32BE(frames, at + 8);
  if (bytes) frame.writeUInt32BE(bytes, at + (frames ? 12 : 8));
  return frame;
}

function id3v1(): Buffer {
  const tag = Buffer.alloc(128);
  tag.write("TAG", 0, "latin1");
  return tag;
}

describe("readAudioHeader: MP3", () => {
  it("reads a variable-rate stream's length and average bitrate from its Xing header, past an ID3v2 tag", async () => {
    const bytes = Buffer.concat([id3(2000), xingFrame({ frames: 2000, bytes: 600_000 }), mpegFrames(5)]);
    const duration = (2000 * 1152) / 44_100;
    expect(await readAs("audio/mpeg", bytes)).toEqual({
      codec: "MP3",
      duration,
      sampleRate: 44_100,
      bitDepth: null,
      channels: 2,
      bitrate: Math.round((600_000 * 8) / duration),
    });
  });

  it("estimates a stream without a header from its bytes at the first frame's rate, an ID3v1 tag left out", async () => {
    expect(await readAs("audio/mpeg", Buffer.concat([mpegFrames(20), id3v1()]))).toEqual({
      codec: "MP3",
      duration: (20 * 417 * 8) / 128_000,
      sampleRate: 44_100,
      bitDepth: null,
      channels: 2,
      bitrate: 128_000,
    });
  });

  // MPEG-2 mono keeps 9 bytes of side information ahead of the Xing header,
  // and its frames hold 576 samples.
  it("finds the Xing header past MPEG-2 mono's shorter side information", async () => {
    const bytes = Buffer.concat([
      xingFrame({ header: MPEG2_LAYER3_MONO, length: 208, at: 13, frames: 1000 }),
      mpegFrames(4, MPEG2_LAYER3_MONO, 208),
    ]);
    expect(await readAs("audio/mpeg", bytes)).toMatchObject({
      duration: (1000 * 576) / 22_050,
      sampleRate: 22_050,
      channels: 1,
    });
  });

  it("reads the frame count from a VBRI header", async () => {
    const first = mpegFrame();
    first.write("VBRI", 36, "latin1");
    first.writeUInt32BE(400_000, 46);
    first.writeUInt32BE(1500, 50);
    const bytes = Buffer.concat([first, mpegFrames(4)]);
    const duration = (1500 * 1152) / 44_100;
    expect(await readAs("audio/mpeg", bytes)).toMatchObject({
      duration,
      bitrate: Math.round((400_000 * 8) / duration),
    });
  });

  // Layers I and II are other codecs than layer III, named MP1 and MP2,
  // though a file may carry them under an .mp3 name.
  it("names a Layer II stream MP2", async () => {
    expect(await readAs("audio/mpeg", mpegFrames(10, MPEG1_LAYER2))).toMatchObject({
      codec: "MP2",
      duration: (10 * 417 * 8) / 128_000,
    });
  });

  it("passes over a lone sync pattern that no frame follows", async () => {
    const bytes = Buffer.concat([Buffer.from(MPEG1_LAYER3), Buffer.alloc(100), mpegFrames(10)]);
    expect((await readAs("audio/mpeg", bytes)).duration).toBeCloseTo((10 * 417 * 8) / 128_000, 9);
  });

  it("refuses bytes with no frames, a frame cut short, or an ADTS stream", async () => {
    await refuses("audio/mpeg", Buffer.alloc(5000));
    await refuses("audio/mpeg", mpegFrame().subarray(0, 200));
    await refuses("audio/mpeg", adtsStream(10));
  });
});

// ---- AAC ----

/** An ADTS frame of AAC LC, `length` bytes with its header: the sampling
 * frequency index (4 is 44.1 kHz), a channel configuration, one raw block. */
function adtsFrame(length = 371, { rateIndex = 4, channels = 2 } = {}): Buffer {
  const frame = Buffer.alloc(length);
  frame[0] = 0xff;
  frame[1] = 0xf1;
  frame[2] = (1 << 6) | (rateIndex << 2) | (channels >> 2);
  frame[3] = ((channels & 3) << 6) | ((length >> 11) & 3);
  frame[4] = (length >> 3) & 0xff;
  frame[5] = ((length & 7) << 5) | 0x1f;
  frame[6] = 0xfc;
  return frame;
}

function adtsStream(count: number, options: Parameters<typeof adtsFrame>[1] = {}): Buffer {
  return Buffer.concat(Array.from({ length: count }, () => adtsFrame(371, options)));
}

describe("readAudioHeader: AAC", () => {
  it("counts every frame of a short stream past an ID3v2 tag", async () => {
    const duration = (43 * 1024) / 44_100;
    expect(await readAs("audio/aac", Buffer.concat([id3(500), adtsStream(43)]))).toEqual({
      codec: "AAC",
      duration,
      sampleRate: 44_100,
      bitDepth: null,
      channels: 2,
      bitrate: Math.round((43 * 371 * 8) / duration),
    });
  });

  // The frames are counted through the first 2 MB, and the rest of the
  // stream extrapolated by its bytes.
  it("extrapolates a long stream's length from its first 2 MB without reading the rest", async () => {
    const bytes = adtsStream(9000);
    const read = countingReader(bytes);
    expect((await readAudioHeader("audio/aac", read, bytes.length)).duration).toBeCloseTo((9000 * 1024) / 44_100, 6);
    expect(read.requested).toBeLessThan(2_300_000);
    expect(bytes.length).toBeGreaterThan(3_000_000);
  });

  it("leaves the channels to the stream for configuration 0, and counts 8 for configuration 7", async () => {
    expect((await readAs("audio/aac", adtsStream(4, { channels: 0 }))).channels).toBeNull();
    expect((await readAs("audio/aac", adtsStream(4, { channels: 7 }))).channels).toBe(8);
    expect((await readAs("audio/aac", adtsStream(4, { rateIndex: 3 }))).sampleRate).toBe(48_000);
  });

  it("refuses MPEG audio frames, and a header cut short", async () => {
    await refuses("audio/aac", mpegFrames(10));
    await refuses("audio/aac", adtsFrame().subarray(0, 5));
  });
});

// ---- Ogg ----

const BEGINS = 2;
const ENDS = 4;

/** One page holding `body` as a single packet, or the part of one that a
 * granule of -1 marks as continuing. */
function oggPage(body: Buffer, { granule = 0n, serial = 0x5eed, flags = 0 } = {}): Buffer {
  const lacing: number[] = [];
  for (let left = body.length; ; left -= 255) {
    lacing.push(Math.min(left, 255));
    if (left < 255) break;
  }
  const head = Buffer.alloc(27);
  head.write("OggS", 0, "latin1");
  head[5] = flags;
  head.writeBigInt64LE(granule, 6);
  head.writeUInt32LE(serial, 14);
  head[26] = lacing.length;
  return Buffer.concat([head, Buffer.from(lacing), body]);
}

function vorbisId({ channels = 2, rate = 44_100, nominal = 128_000 } = {}): Buffer {
  const packet = Buffer.alloc(30);
  packet[0] = 1;
  packet.write("vorbis", 1, "latin1");
  packet[11] = channels;
  packet.writeUInt32LE(rate, 12);
  packet.writeInt32LE(nominal, 20);
  packet[29] = 1;
  return packet;
}

function opusHead({ channels = 2, preSkip = 312 } = {}): Buffer {
  const packet = Buffer.alloc(19);
  packet.write("OpusHead", 0, "latin1");
  packet[8] = 1;
  packet[9] = channels;
  packet.writeUInt16LE(preSkip, 10);
  packet.writeUInt32LE(44_100, 12);
  return packet;
}

describe("readAudioHeader: Ogg", () => {
  it("reads Vorbis's identification header and the length from the stream's last page", async () => {
    const headers = [
      oggPage(vorbisId(), { flags: BEGINS }),
      oggPage(Buffer.alloc(30_000), { granule: -1n }),
      oggPage(Buffer.alloc(9000)),
    ];
    const audio = [
      oggPage(Buffer.alloc(4000), { granule: 44_100n }),
      ...Array.from({ length: 40 }, (_, i) => oggPage(Buffer.alloc(60_000), { granule: BigInt(44_100 * (i + 2)) })),
      oggPage(Buffer.alloc(4000), { granule: 44_100n * 45n, flags: ENDS }),
      // A page of another stream, later and further along, is not this one's end.
      oggPage(Buffer.alloc(100), { granule: 999_999_999n, serial: 0xabc }),
    ];
    const bytes = Buffer.concat([...headers, ...audio]);
    const audioBytes = Buffer.concat(audio).length;
    const read = countingReader(bytes);
    expect(await readAudioHeader("audio/ogg", read, bytes.length)).toEqual({
      codec: "Vorbis",
      duration: 45,
      sampleRate: 44_100,
      bitDepth: null,
      channels: 2,
      bitrate: Math.round((audioBytes * 8) / 45),
    });
    expect(read.requested).toBeLessThan(70_000);
  });

  it("falls back to Vorbis's nominal bitrate where no page gives a length", async () => {
    const bytes = Buffer.concat([oggPage(vorbisId({ channels: 1 }), { flags: BEGINS }), oggPage(Buffer.alloc(500))]);
    expect(await readAs("audio/ogg", bytes)).toMatchObject({ duration: null, bitrate: 128_000, channels: 1 });
  });

  // Opus decodes at 48 kHz whatever rate its source had, and its first
  // granules count the pre-skip the decoder drops.
  it("reads OpusHead at 48 kHz and takes the pre-skip off the last granule", async () => {
    const audio = [
      oggPage(Buffer.alloc(3000), { granule: 48_000n + 312n }),
      oggPage(Buffer.alloc(3000), { granule: 5n * 48_000n + 312n, flags: ENDS }),
    ];
    const bytes = Buffer.concat([
      oggPage(opusHead(), { flags: BEGINS }),
      oggPage(Buffer.from("OpusTags\0\0\0\0\0\0\0\0", "latin1")),
      ...audio,
    ]);
    expect(await readAs("audio/ogg", bytes)).toEqual({
      codec: "Opus",
      duration: 5,
      sampleRate: 48_000,
      bitDepth: null,
      channels: 2,
      bitrate: Math.round((Buffer.concat(audio).length * 8) / 5),
    });
  });

  it("reads FLAC's STREAMINFO from its Ogg mapping header", async () => {
    const mapping = Buffer.concat([
      Buffer.from("\x7fFLAC\x01\x00\x00\x01fLaC", "latin1"),
      metadataBlock(0, streamInfo({ rate: 48_000, bits: 24 }), true),
    ]);
    const bytes = Buffer.concat([
      oggPage(mapping, { flags: BEGINS }),
      oggPage(Buffer.alloc(2000), { granule: 96_000n, flags: ENDS }),
    ]);
    expect(await readAs("audio/ogg", bytes)).toMatchObject({
      codec: "FLAC",
      duration: 2,
      sampleRate: 48_000,
      bitDepth: 24,
    });
  });

  it("refuses bytes that aren't Ogg, a first page cut short, or a stream of another codec", async () => {
    await refuses("audio/ogg", Buffer.from("RIFF and more bytes than a page header takes"));
    await refuses("audio/ogg", oggPage(vorbisId(), { flags: BEGINS }).subarray(0, 40));
    await refuses("audio/ogg", oggPage(Buffer.from("\x80theora\x03\x02\x01", "latin1"), { flags: BEGINS }));
  });
});

// ---- M4A ----

function timeHeader(type: "mvhd" | "mdhd", timescale: number, length: number): Buffer {
  const fields = Buffer.alloc(type === "mvhd" ? 100 : 24);
  fields.writeUInt32BE(timescale, 12);
  fields.writeUInt32BE(length, 16);
  return box(type, fields);
}

function handler(type: string): Buffer {
  const fields = Buffer.alloc(25);
  fields.write(type, 8, "latin1");
  return box("hdlr", fields);
}

/** An ISO audio sample entry; a rate past 65535 Hz doesn't fit its 16.16
 * field and is written as 0. */
function audioEntry(format: string, { channels = 2, rate = 44_100, boxes = [] as Buffer[] } = {}): Buffer {
  const fields = Buffer.alloc(28);
  fields.writeUInt16BE(1, 6);
  fields.writeUInt16BE(channels, 16);
  fields.writeUInt16BE(16, 18);
  fields.writeUInt32BE(rate <= 0xffff ? rate * 65536 : 0, 24);
  return box(format, fields, ...boxes);
}

/** An ES descriptor, its length in the four-byte form, around a decoder
 * configuration naming the object type and average bitrate. */
function esds(objectType: number, avgBitrate: number): Buffer {
  const specific = Buffer.from([0x05, 0x02, 0x12, 0x10]);
  const config = Buffer.concat([
    Buffer.from([0x04, 13 + specific.length, objectType, 0x15, 0, 0, 0]),
    uint32(avgBitrate),
    uint32(avgBitrate),
    specific,
  ]);
  const sl = Buffer.from([0x06, 0x01, 0x02]);
  const es = Buffer.concat([Buffer.from([0x03, 0x80, 0x80, 0x80, 3 + config.length + sl.length, 0, 1, 0]), config, sl]);
  return box("esds", Buffer.alloc(4), es);
}

function alacCookie({ bits = 24, channels = 2, rate = 96_000 } = {}): Buffer {
  const fields = Buffer.alloc(28);
  fields.writeUInt32BE(4096, 4);
  fields[9] = bits;
  fields[13] = channels;
  fields.writeUInt32BE(rate * bits * channels, 20);
  fields.writeUInt32BE(rate, 24);
  return box("alac", fields);
}

function soundTrack(entry: Buffer, { timescale = 44_100, length = 0 } = {}): Buffer {
  const stsd = box("stsd", Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), entry);
  return box(
    "trak",
    box("tkhd", Buffer.alloc(84)),
    box("mdia", timeHeader("mdhd", timescale, length), handler("soun"), box("minf", box("stbl", stsd))),
  );
}

const pictureTrack = box("trak", box("mdia", handler("vide"), box("minf", box("stbl", box("stsd", Buffer.alloc(8))))));

function m4a(
  entry: Buffer,
  {
    movie = [1000, 5000],
    media = {} as Parameters<typeof soundTrack>[1],
    mdat = 100_000,
    tracks = undefined as Buffer[] | undefined,
  } = {},
): Buffer {
  const moov = box(
    "moov",
    timeHeader("mvhd", movie[0], movie[1]),
    ...(tracks ?? [pictureTrack, soundTrack(entry, media)]),
  );
  return Buffer.concat([
    box("ftyp", Buffer.from("M4A \0\0\0\0M4A isom", "latin1")),
    box("mdat", Buffer.alloc(mdat)),
    moov,
  ]);
}

describe("readAudioHeader: M4A", () => {
  it("reads the first audio track behind the media data, past a picture track, with the average bitrate its decoder configuration gives", async () => {
    const bytes = m4a(audioEntry("mp4a", { boxes: [esds(0x40, 128_000)] }), { mdat: 2_000_000 });
    const read = countingReader(bytes);
    expect(await readAudioHeader("audio/mp4", read, bytes.length)).toEqual({
      codec: "AAC",
      duration: 5,
      sampleRate: 44_100,
      bitDepth: null,
      channels: 2,
      bitrate: 128_000,
    });
    expect(read.requested).toBeLessThan(2000);
  });

  it("measures the bitrate over the media data where the configuration gives none, and names MP3 in an mp4a entry", async () => {
    expect(await readAs("audio/mp4", m4a(audioEntry("mp4a", { boxes: [esds(0x6b, 0)] })))).toMatchObject({
      codec: "MP3",
      bitrate: (100_000 * 8) / 5,
    });
  });

  // A rate past 65535 Hz can't sit in the entry's own field: ALAC's cookie
  // gives it in full, and the track's timescale stands in for other codecs.
  it("reads ALAC's depth and rate from its cookie, and another codec's high rate from the track's timescale", async () => {
    expect(await readAs("audio/mp4", m4a(audioEntry("alac", { rate: 96_000, boxes: [alacCookie()] })))).toMatchObject({
      codec: "ALAC",
      sampleRate: 96_000,
      bitDepth: 24,
      channels: 2,
      bitrate: (100_000 * 8) / 5,
    });
    const highRate = m4a(audioEntry("mp4a", { rate: 192_000 }), { media: { timescale: 192_000 } });
    expect((await readAs("audio/mp4", highRate)).sampleRate).toBe(192_000);
  });

  it("reads Opus at 48 kHz and FLAC's STREAMINFO from its dfLa box", async () => {
    const opus = audioEntry("Opus", {
      rate: 48_000,
      boxes: [box("dOps", Buffer.from([0, 2, 1, 56, 0, 0, 0xbb, 0x80, 0, 0, 0]))],
    });
    expect(await readAs("audio/mp4", m4a(opus))).toMatchObject({ codec: "Opus", sampleRate: 48_000, channels: 2 });
    const dfLa = box("dfLa", Buffer.alloc(4), metadataBlock(0, streamInfo({ rate: 48_000, bits: 24 }), true));
    expect(await readAs("audio/mp4", m4a(audioEntry("fLaC", { rate: 48_000, boxes: [dfLa] })))).toMatchObject({
      codec: "FLAC",
      sampleRate: 48_000,
      bitDepth: 24,
    });
  });

  it("takes the track's own length where the movie gives none", async () => {
    const bytes = m4a(audioEntry("mp4a"), { movie: [1000, 0], media: { timescale: 44_100, length: 44_100 * 3 } });
    expect((await readAs("audio/mp4", bytes)).duration).toBe(3);
  });

  it("refuses a file with no movie header, no audio track, or a malformed box", async () => {
    await refuses("audio/mp4", Buffer.concat([box("ftyp", Buffer.from("M4A ")), box("mdat", Buffer.alloc(100))]));
    await expect(readAs("audio/mp4", m4a(audioEntry("mp4a"), { tracks: [pictureTrack] }))).rejects.toThrow(
      /no audio track/,
    );
    const malformed = Buffer.concat([box("moov", Buffer.from([0, 0, 0, 3, 0x74, 0x72, 0x61, 0x6b]))]);
    await refuses("audio/mp4", malformed);
    await refuses("audio/mp4", m4a(audioEntry("mp4a")).subarray(0, 100_050));
  });
});

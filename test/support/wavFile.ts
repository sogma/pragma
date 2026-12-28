/** A 16-bit PCM WAV: silence, or in every channel what `sample` gives for a
 * time in seconds, from -1 to 1. */
export function wavBytes(rate: number, channels: number, frames: number, sample?: (time: number) => number): Buffer {
  const data = frames * channels * 2;
  const bytes = Buffer.alloc(44 + data);
  bytes.write("RIFF", 0, "ascii");
  bytes.writeUInt32LE(36 + data, 4);
  bytes.write("WAVEfmt ", 8, "ascii");
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * channels * 2, 28);
  bytes.writeUInt16LE(channels * 2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36, "ascii");
  bytes.writeUInt32LE(data, 40);
  for (let at = 0; sample && at < frames * channels; at++) {
    bytes.writeInt16LE(Math.round(sample(Math.floor(at / channels) / rate) * 32767), 44 + at * 2);
  }
  return bytes;
}

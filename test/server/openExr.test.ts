import { FloatType } from "three";
import { EXRLoader } from "three/addons/loaders/EXRLoader.js";
import { describe, expect, it } from "vitest";
import { openExr, openExrBytes } from "../../src/server/openExr.ts";

const decode = (file: Uint8Array) => new EXRLoader().setDataType(FloatType).parse(Uint8Array.from(file).buffer);

describe("a canvas as OpenEXR", () => {
  it("budgets the uncompressed file and refuses a block beyond the signed size field before drawing", () => {
    const width = 2 ** 23;
    expect(() => openExrBytes(width, 16, 32, false)).toThrow("too wide");
    expect(openExrBytes(width, 15, 32, false)).toBeGreaterThan(width * 15 * 16);
    expect(openExrBytes(width, 16, 16, false)).toBeGreaterThan(width * 16 * 8);
  });

  it("linearizes fractional sRGB values before premultiplying and keeps alpha linear", async () => {
    const data = Float32Array.of(255, 127.5, 5.1, 127.5, 255, 255, 255, 0);
    const picture = decode(await openExr({ width: 2, height: 1, data }, 32, false));
    expect(picture).toMatchObject({
      header: {
        channels: ["A", "B", "G", "R"].map((name) => ({ name, pixelType: 2 })),
        chromaticities: { redX: expect.closeTo(0.64), whiteY: expect.closeTo(0.329) },
        compression: "ZIP_COMPRESSION",
      },
    });
    expect(picture.data).toEqual(Float32Array.of(0.5, 0.10702057, 0.0007739938, 0.5, 0, 0, 0, 0));
  });

  it("lays the picture over white in sRGB for a file without alpha", async () => {
    const data = Float32Array.of(0, 127.5, 255, 127.5, 0, 0, 0, 0);
    const picture = decode(await openExr({ width: 2, height: 1, data }, 32, true));
    expect(picture).toMatchObject({ header: { channels: [{ name: "B" }, { name: "G" }, { name: "R" }] } });
    expect(picture.data).toEqual(Float32Array.of(0.21404114, 0.52252155, 1, 1, 1, 1, 1, 1));
  });

  it("leaves a tiny block raw if compression would make it larger", async () => {
    const data = Float32Array.of(255, 0, 127.5, 127.5);
    const file = Buffer.from(await openExr({ width: 1, height: 1, data }, 16, false));
    expect(file.readInt32LE(file.length - 12)).toBe(8);
    const picture = decode(file);
    expect(picture).toMatchObject({
      header: { channels: ["A", "B", "G", "R"].map((name) => ({ name, pixelType: 1 })) },
    });
    expect(picture.data).toEqual(Float32Array.of(0.5, 0, Math.f16round(0.10702057), 0.5));
  });

  it.each([16, 32] as const)("indexes compressed blocks, including a short last one, at %i bits", async (depth) => {
    const width = 41;
    const height = 35;
    const data = new Float32Array(width * height * 4);
    for (let y = 0; y < height; y++) data.set([0, 255, 0, y], y * width * 4);
    const file = Buffer.from(await openExr({ width, height, data }, depth, false));

    // The texture loader reads sequentially. A reader seeking a row also
    // needs every block's offset in the table after the header.
    let table = 8;
    while (file[table]) {
      const size = file.indexOf(0, file.indexOf(0, table) + 1) + 1;
      table = size + 4 + file.readInt32LE(size);
    }
    table++;
    let at = table + 3 * 8;
    for (let block = 0; block < 3; block++) {
      expect(file.readBigUInt64LE(table + block * 8)).toBe(BigInt(at));
      expect(file.readInt32LE(at)).toBe(block * 16);
      const length = file.readInt32LE(at + 4);
      expect(length).toBeLessThan(Math.min(height - block * 16, 16) * width * 4 * (depth / 8));
      at += 8 + length;
    }
    expect(at).toBe(file.length);

    const picture = decode(file);
    expect(picture).toMatchObject({ width, height });
    // Texture coordinates start at the bottom left.
    for (let y = 0; y < height; y++) {
      const first = (height - 1 - y) * width * 4;
      const alpha = depth === 16 ? Math.f16round(y / 255) : Math.fround(y / 255);
      expect(picture.data?.slice(first, first + 4)).toEqual(Float32Array.of(0, alpha, 0, alpha));
    }
  });
});

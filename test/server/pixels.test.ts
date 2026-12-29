import { describe, expect, it } from "vitest";
import { type Channels, trim } from "../../src/server/pixels.ts";

describe("a picture cut to what shows", () => {
  // Each pixel holds its place in its color, and shows where `alpha` says.
  function picture<Data extends Channels>(
    width: number,
    height: number,
    alpha: (x: number, y: number) => number,
    make: (length: number) => Data,
  ) {
    const data = make(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) data.set([x, y, 0, alpha(x, y)], (y * width + x) * 4);
    }
    return { width, height, data };
  }
  const bytes = (length: number) => new Uint8Array(length);

  it("is the smallest box around every pixel that isn't clear", async () => {
    const shown = new Set(["3,1", "1,2", "2,4"]);
    const cut = await trim(picture(6, 7, (x, y) => (shown.has(`${x},${y}`) ? 1 : 0), bytes));
    expect(cut).toMatchObject({ width: 3, height: 4 });
    const places = Array.from({ length: 12 }, (_, i) => [...(cut?.data.subarray(i * 4, i * 4 + 2) ?? [])]);
    expect(places).toEqual([1, 2, 3, 4].flatMap((y) => [1, 2, 3].map((x) => [x, y])));
  });

  it("is the picture itself where its corners show, and nothing where none of it does", async () => {
    const whole = picture(5, 3, (x, y) => (x % 4 || y % 2 ? 0 : 255), bytes);
    expect(await trim({ ...whole, data: whole.data.slice() })).toEqual(whole);
    expect(await trim(picture(5, 3, () => 0, bytes))).toBeUndefined();
  });

  it("counts a float from the least that 16 bits would hold", async () => {
    const least = 0.5 / 257;
    const fades = (x: number) => [0, least / 2, least * 1.01, 9, least * 1.01, 1e-7][x];
    const cut = await trim(picture(6, 1, fades, (length) => new Float32Array(length)));
    expect(cut).toMatchObject({ width: 3, height: 1 });
    expect(cut?.data[0]).toBe(2);
    expect(await trim(picture(6, 1, fades, (length) => new Uint16Array(length)))).toMatchObject({ width: 1 });
  });

  it("answers others while it reads and moves a large one", async () => {
    let answered = 0;
    const timer = setInterval(() => answered++);
    const large = picture(2048, 2048, (x, y) => (x > 0 && y > 0 ? 255 : 0), bytes);
    answered = 0;
    const cut = await trim(large);
    clearInterval(timer);
    expect(answered).toBeGreaterThan(0);
    expect(cut).toMatchObject({ width: 2047, height: 2047 });
    expect([...(cut?.data.subarray(-4) ?? [])]).toEqual([2047 % 256, 2047 % 256, 0, 255]);
  });
});

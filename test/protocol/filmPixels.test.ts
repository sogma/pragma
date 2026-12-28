import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DEFAULT_FILM, type LayerFilm } from "../../src/protocol/canvasFilm.ts";
import {
  applyFilm,
  createFilmSource,
  drawFilmPixels,
  drawsFilm,
  drawTile,
  FILM_TILE,
  type FilmFrame,
  filmDiffusion,
  filmReach,
} from "../../src/protocol/filmPixels.ts";

const allOff: LayerFilm = {
  ...DEFAULT_FILM,
  grainOff: true,
  softnessOff: true,
  halationOff: true,
  bloomOff: true,
};
const grain = { ...allOff, grainOff: false };

function picture(width: number, height: number) {
  const pixels = new Float32Array(width * height * 4);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const light = x % 61 < 25 && y % 79 < 45;
      pixels[i] = light ? 255 : x % 128;
      pixels[i + 1] = light ? 221 : (x + y) % 128;
      pixels[i + 2] = light ? 191 : y % 128;
      pixels[i + 3] = light ? 255 : (x * 3 + y * 11) % 256;
    }
  }
  return pixels;
}

function opaque(width: number, height: number) {
  return picture(width, height).map((v, i) => (i % 4 === 3 ? 255 : v));
}

function crop(data: Float32Array, width: number, box: FilmFrame) {
  const result = new Float32Array(box.width * box.height * 4);
  for (let y = 0; y < box.height; y++) {
    const i = ((box.y + y) * width + box.x) * 4;
    result.set(data.subarray(i, i + box.width * 4), y * box.width * 4);
  }
  return result;
}

// An export rounds its finished picture, halves up.
const exported = (data: Float32Array) => Uint8Array.from(data, (v) => Math.floor(v + 0.5));

const digest = (data: Uint8Array | Float64Array) => createHash("sha256").update(data).digest("hex").slice(0, 16);

describe("Film pixels", () => {
  // A Flow finds the picture a model made by the bytes of what the model was
  // given. A byte that moves here has the model asked, and paid, again.
  describe("keeps every byte an export has", () => {
    const whole = { x: 0, y: 0, width: 421, height: 307 };
    it.each<[string, string, Partial<LayerFilm>, FilmFrame?, typeof opaque?]>([
      ["every part", "208da13aae7b614c", {}],
      ["every part, no pixel clear", "bf2e6c98636b3651", {}, whole, opaque],
      ["coarse gray grain", "43527cd5c71565a7", { format: 8, size: 3, roughness: 100, chroma: 0 }],
      ["fine colored grain", "1d4a59d87d8f7ea0", { format: 65, size: 0.5, chroma: 100, seed: 9 }],
      ["a crop of a large layer", "d3c770a40397c1ed", { format: 16 }, { x: 907, y: 611, width: 6000, height: 4000 }],
      ["a preview", "9ea59bdf864021e4", {}, { ...whole, width: 1138, height: 830, scale: 0.37 }],
      [
        "the widest softness",
        "b11b0ed4053fa0ce",
        { ...allOff, softnessOff: false, softness: 100 },
        { ...whole, width: 16384 },
        opaque,
      ],
      [
        "light wider than the picture",
        "628224cf90326247",
        { threshold: 0, halation: 100, radius: 100, bloomRadius: 100 },
      ],
    ])("%s", (_, bytes, change, frame = whole, draw = picture) => {
      const data = draw(whole.width, whole.height);
      applyFilm(data, whole.width, whole.height, { ...DEFAULT_FILM, ...change }, frame);
      expect(digest(exported(data))).toBe(bytes);
    });

    // Rounding hides nearly every sum taken in another order, not all of them.
    // At 35 mm nothing here depends on the machine's own power function.
    it("down to the last bit of each value before it is rounded", () => {
      const { width, height } = whole;
      const values = [picture, opaque].map((draw) => {
        const pass = createFilmSource(draw(width, height), width, height)({ ...DEFAULT_FILM, format: 35 });
        const target = new Float64Array(width * height * 4);
        drawFilmPixels(pass, target as unknown as Float32Array);
        return digest(target);
      });
      expect(values).toEqual(["9a673e748e919afc", "8c444f169ea8b37b"]);
    });

    it("on a value halfway between two, where a sum in another order lands on the other", () => {
      const row = (...grays: number[]) => Float32Array.from(grays.flatMap((v) => [v, v, v, 255]));
      const film = { ...allOff, halationOff: false, format: 35 as const, tint: "#cccccc" };
      for (const radius of [82, 83]) {
        const data = row(255, 255, 159, 159);
        applyFilm(data, 4, 1, { ...film, halation: 77.659807, threshold: 100, radius });
        expect(data[8]).toBe(209.5);
        expect(exported(data)).toEqual(exported(row(255, 255, 210, 226)));
      }
    });
  });

  it("leaves an adjustment with every component bypassed or at zero alone", () => {
    for (const film of [allOff, { ...DEFAULT_FILM, grain: 0, softness: 0, bloom: 0, halation: 0 }]) {
      const data = picture(19, 17);
      expect(drawsFilm(film)).toBe(false);
      expect(filmReach(film)).toBe(0);
      applyFilm(data, 19, 17, film);
      expect(data).toEqual(picture(19, 17));
    }
    expect(filmReach(grain)).toBe(0);
  });

  it("keeps the grain and both light maps through a size drag, and replaces only the map that changed", () => {
    const source = createFilmSource(picture(66, 73), 66, 73);
    const initial = source(DEFAULT_FILM);
    const dragged = source({ ...DEFAULT_FILM, size: 2.3, roughness: 52, chroma: 11, grain: 60 });
    expect(dragged.noise).toBe(initial.noise);
    expect(dragged.halo).toBe(initial.halo);
    expect(dragged.glow).toBe(initial.glow);
    const next = source({ ...DEFAULT_FILM, seed: 0 });
    expect(next.noise).not.toBe(initial.noise);
    expect(next.halo).toBe(initial.halo);
    expect(next.glow).toBe(initial.glow);
    const changed = source({ ...DEFAULT_FILM, seed: 0, threshold: 90 });
    expect(changed.noise).toBe(next.noise);
    expect(changed.halo).not.toBe(next.halo);
    expect(changed.glow).toBe(next.glow);
    const small = source({ ...DEFAULT_FILM, format: 8 });
    expect(small.size).toBeCloseTo(initial.size * 3.5);
    expect(small.amp).toBeGreaterThan(initial.amp);
  });

  it("anchors seeded grain to the layer and preserves coverage", () => {
    const width = 83,
      height = 91;
    const raw = picture(width, height);
    const left = raw.slice();
    const right = raw.slice();
    applyFilm(left, width, height, grain);
    applyFilm(right, width, height, { ...grain, seed: 123 });
    expect(left.some((v, i) => v !== right[i])).toBe(true);
    expect(left.every((v, i) => i % 4 !== 3 || v === raw[i])).toBe(true);
    const box = { x: 3, y: 11, width: 65, height: 69 };
    const patch = crop(raw, width, box);
    applyFilm(patch, box.width, box.height, grain, { ...box, width, height });
    expect(patch).toEqual(crop(left, width, box));
  });

  it("scatters highlights into adjacent darks, preserving alpha and ignoring RGB hidden under zero alpha", () => {
    const width = 100,
      height = 50;
    const bright = new Float32Array(width * height * 4);
    for (let i = 0; i < bright.length; i += 4) {
      const v = (i / 4) % width < 50 ? 255 : 0;
      bright.set([v, v, v, 255], i);
    }
    const halo = bright.slice();
    applyFilm(halo, width, height, { ...allOff, halationOff: false, tint: "#ff0000" });
    const i = 4 * (25 * width + 52);
    expect(halo[i]).toBeGreaterThan(0);
    expect(halo[i + 1]).toBe(0);
    expect(halo[i + 2]).toBe(0);
    const bloom = bright.slice();
    applyFilm(bloom, width, height, { ...allOff, bloomOff: false });
    expect(bloom[i]).toBeGreaterThan(0);
    expect(bloom[i + 1]).toBe(bloom[i]);
    expect(bloom[i + 2]).toBe(bloom[i]);
    for (let p = 0; p < bright.length; p += 4) if (bright[p]) bright[p + 3] = 0;
    const dark = bright.slice();
    applyFilm(dark, width, height, { ...DEFAULT_FILM, grainOff: true });
    expect(dark.every((v, i) => v === bright[i])).toBe(true);
  });

  it("matches a full pass at tile boundaries, with light and diffusion reading past the edges", () => {
    const width = 509,
      height = 421;
    const input = picture(width, height);
    const out = new Float32Array(input.length);
    const film = { ...DEFAULT_FILM, format: 16 as const };
    const frame = { x: 137, y: 201, width: 4536, height: 4213 };
    const whole = createFilmSource(input, width, height, frame)(film);
    for (let y = 0; y < height; y += 100) {
      const rows = Math.min(100, height - y);
      // A band is given the rows it reads and no others.
      const first = Math.max(0, y - whole.margin);
      const pixels = input.subarray(first * width * 4, (y + rows + whole.margin) * width * 4);
      const pass = { ...whole, pixels, first };
      for (let x = 0; x < width; x += FILM_TILE) {
        const across = Math.min(FILM_TILE, width - x);
        const tile = new Float32Array(across * rows * 4);
        drawTile(pass, tile, x, y, across, rows, filmDiffusion(pass, x, y, across, rows));
        for (let row = 0; row < rows; row++) {
          const from = row * across * 4;
          out.set(tile.subarray(from, from + across * 4), ((y + row) * width + x) * 4);
        }
      }
    }
    const expected = input.slice();
    applyFilm(expected, width, height, film, frame);
    // The running sums of a blur leave each tile's values a last bit apart.
    const [drawn, all] = [exported(out), exported(expected)];
    expect(drawn.every((v, i) => v === all[i])).toBe(true);
    const at = { x: 271, y: 95, width: 98, height: 198 };
    const pad = filmReach({ ...film, radius: 5, bloomRadius: 8 });
    const span = { x: at.x - pad, y: at.y - pad, width: at.width + 2 * pad, height: at.height + 2 * pad };
    const patch = crop(input, width, span);
    const short = { ...film, radius: 5, bloomRadius: 8 };
    applyFilm(patch, span.width, span.height, short, { ...frame, x: frame.x + span.x, y: frame.y + span.y });
    applyFilm(input, width, height, short, frame);
    const reference = exported(crop(input, width, at));
    const clipped = exported(crop(patch, span.width, { ...at, x: pad, y: pad }));
    expect(clipped.every((v, i) => v === reference[i])).toBe(true);
  });
});

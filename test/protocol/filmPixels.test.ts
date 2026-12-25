import { describe, expect, it } from "vitest";
import { DEFAULT_FILM, type LayerFilm } from "../../src/protocol/canvasFilm.ts";
import {
  applyFilm,
  applyFilmTiles,
  createFilmSource,
  drawsFilm,
  type FilmFrame,
  filmReach,
  prepareFilm,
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
  const pixels = new Uint8Array(width * height * 4);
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

function crop(data: Uint8Array, width: number, box: FilmFrame) {
  const result = new Uint8Array(box.width * box.height * 4);
  for (let y = 0; y < box.height; y++) {
    const i = ((box.y + y) * width + box.x) * 4;
    result.set(data.subarray(i, i + box.width * 4), y * box.width * 4);
  }
  return result;
}

describe("Film pixels", () => {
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
    const initial = prepareFilm(source, DEFAULT_FILM);
    const dragged = prepareFilm(source, { ...DEFAULT_FILM, size: 2.3, roughness: 52, chroma: 11, grain: 60 });
    expect(dragged.noise).toBe(initial.noise);
    expect(dragged.halo).toBe(initial.halo);
    expect(dragged.glow).toBe(initial.glow);
    const next = prepareFilm(source, { ...DEFAULT_FILM, seed: 0 });
    expect(next.noise).not.toBe(initial.noise);
    expect(next.halo).toBe(initial.halo);
    expect(next.glow).toBe(initial.glow);
    const changed = prepareFilm(source, { ...DEFAULT_FILM, seed: 0, threshold: 90 });
    expect(changed.noise).toBe(next.noise);
    expect(changed.halo).not.toBe(next.halo);
    expect(changed.glow).toBe(next.glow);
    const small = prepareFilm(source, { ...DEFAULT_FILM, format: 8 });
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
    const bright = new Uint8Array(width * height * 4);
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

  it("matches a full pass at tile boundaries, with light and diffusion reading past the edges", async () => {
    const width = 509,
      height = 421;
    const input = picture(width, height);
    const out = new Uint8Array(input.length);
    const film = { ...DEFAULT_FILM, format: 16 as const };
    const frame = { x: 137, y: 201, width: 4536, height: 4213 };
    let yielded = 0;
    await applyFilmTiles(
      input,
      width,
      height,
      film,
      frame,
      async () => {
        ++yielded;
      },
      out,
    );
    const expected = input.slice();
    applyFilm(expected, width, height, film, frame);
    expect(yielded).toBeGreaterThan(0);
    expect(out.every((v, i) => v === expected[i])).toBe(true);
    const at = { x: 271, y: 95, width: 98, height: 198 };
    const pad = filmReach({ ...film, radius: 5, bloomRadius: 8 });
    const span = { x: at.x - pad, y: at.y - pad, width: at.width + 2 * pad, height: at.height + 2 * pad };
    const patch = crop(input, width, span);
    const short = { ...film, radius: 5, bloomRadius: 8 };
    applyFilm(patch, span.width, span.height, short, { ...frame, x: frame.x + span.x, y: frame.y + span.y });
    applyFilm(input, width, height, short, frame);
    const reference = crop(input, width, at);
    const clipped = crop(patch, span.width, { ...at, x: pad, y: pad });
    expect(clipped.every((v, i) => v === reference[i])).toBe(true);
  });
});

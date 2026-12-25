import { describe, expect, it } from "vitest";
import { type CanvasFilmLayer, canvasFilters } from "../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM, type LayerFilm } from "../../src/protocol/canvasFilm.ts";
import { filmId, filmSteps } from "../../src/protocol/filmFilter.ts";

const svg = (values: Partial<LayerFilm>) => filmSteps({ ...DEFAULT_FILM, ...values });

describe("Film in a standalone canvas", () => {
  it("shares filters for equal settings and separates different dimensions, seeds, tints and blends", () => {
    const settings = [
      DEFAULT_FILM,
      { ...DEFAULT_FILM, size: 1.1001 },
      { ...DEFAULT_FILM, seed: 123 },
      { ...DEFAULT_FILM, tint: "#aaaaaa" },
    ];
    const layers = [...settings, DEFAULT_FILM].map((film) => ({
      name: "Photo",
      src: "a.png",
      x: 0,
      y: 0,
      opacity: 1,
      adjustments: [{ filter: "film" as const, film }],
    }));
    const film: CanvasFilmLayer = { kind: "adjustment", name: "Film", filter: "film", opacity: 1, film: DEFAULT_FILM };
    const filters = canvasFilters([film, { ...film, opacity: 0.4 }, { ...film, blend: "screen" }, ...layers], {
      width: 300,
      height: 100,
    });
    expect(filters?.match(/<filter id=/g)).toHaveLength(settings.length + 2);
    expect(filters).toContain(`<filter id="adjustment-${filmId(DEFAULT_FILM)}-normal"`);
    expect(filters).toContain(`<filter id="adjustment-${filmId(DEFAULT_FILM)}-screen"`);
    for (const film of settings) {
      expect(filmId(film)).toMatch(/^film-[\w-]+$/);
      expect(filters).toContain(`<filter id="${filmId(film)}"`);
    }
  });

  it("tiles a bounded grain sample and applies it most strongly in the midtones", () => {
    const grain = svg({ softnessOff: true, bloomOff: true, halationOff: true });
    expect(grain).toMatch(/<feTurbulence [^>]*width="256" height="256"[^>]*\/><feTile\/>/);
    expect(grain).not.toContain("feGaussianBlur");
    const response = grain
      .match(/result="response"><feFuncA type="table" tableValues="([^"]+)"/)?.[1]
      .split(" ")
      .map(Number);
    expect(response?.[0]).toBe(0.08);
    expect(response?.[32]).toBe(1);
    expect(response?.at(-1)).toBe(0.08);
  });

  it("scales grain and scatter with the format, leaving the seed alone", () => {
    const parameters = (format: LayerFilm["format"]) => {
      const filter = svg({ format, softnessOff: true, bloomOff: true });
      return {
        seed: filter.match(/seed="(\d+)"/)?.[1],
        frequency: Number(filter.match(/baseFrequency="([^"]+)"/)?.[1]),
        radius: Number(filter.match(/in="emission" stdDeviation="([^"]+)"/)?.[1]),
      };
    };
    const normal = parameters(35);
    const small = parameters(8);
    expect(small.seed).toBe(normal.seed);
    expect(small.frequency * 3.5).toBeCloseTo(normal.frequency, 5);
    expect(small.radius).toBeCloseTo(normal.radius * 3.5);
  });

  it("blends the enabled parts with the original colors before restoring coverage", () => {
    const mix = canvasFilters(
      [
        {
          kind: "adjustment",
          name: "Film",
          filter: "film",
          blend: "multiply",
          opacity: 0.53,
          film: { ...DEFAULT_FILM, grainOff: true, bloomOff: true },
        },
      ],
      { width: 300, height: 100 },
    );
    expect(mix).toContain('result="halo"');
    expect(mix).not.toContain('result="bloom"');
    expect(mix).not.toContain("feTurbulence");
    expect(mix).toContain(
      '<feBlend in2="SourceGraphic" mode="multiply"/><feComposite in2="SourceGraphic" operator="in"/></filter>',
    );
  });
});

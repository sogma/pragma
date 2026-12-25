/** Size and both radii are measured at 35 mm. Only the view scales them,
 * so switching formats never rounds a saved dimension. */
export const FILM_SCALE = { 8: 3.5, 16: 1.96, 35: 1, 65: 0.63 } as const;
export type FilmFormat = keyof typeof FILM_SCALE;

interface FilmResponse {
  softness: number;
  grain: number;
  size: number;
  roughness: number;
  chroma: number;
  halation: number;
  radius: number;
  threshold: number;
  tint: string;
  bloom: number;
  bloomRadius: number;
  bloomThreshold: number;
}

export const FILM_EMULSIONS = {
  fine: {
    name: "Fine grain",
    detail: "Low scatter",
    params: {
      softness: 6,
      grain: 17,
      size: 0.7,
      roughness: 12,
      chroma: 10,
      halation: 12,
      radius: 7,
      threshold: 84,
      tint: "#ff8044",
      bloom: 7,
      bloomRadius: 22,
      bloomThreshold: 84,
    },
  },
  classic: {
    name: "Classic negative",
    detail: "Balanced",
    params: {
      softness: 20,
      grain: 33,
      size: 1,
      roughness: 30,
      chroma: 16,
      halation: 32,
      radius: 12,
      threshold: 76,
      tint: "#ff632f",
      bloom: 16,
      bloomRadius: 32,
      bloomThreshold: 76,
    },
  },
  fast: {
    name: "High speed",
    detail: "Coarse grain",
    params: {
      softness: 26,
      grain: 65,
      size: 1.5,
      roughness: 65,
      chroma: 31,
      halation: 42,
      radius: 15,
      threshold: 73,
      tint: "#ff6226",
      bloom: 20,
      bloomRadius: 34,
      bloomThreshold: 72,
    },
  },
  unbacked: {
    name: "Unbacked",
    detail: "Red halos",
    params: {
      softness: 22,
      grain: 42,
      size: 1.1,
      roughness: 38,
      chroma: 22,
      halation: 68,
      radius: 18,
      threshold: 65,
      tint: "#ff4821",
      bloom: 23,
      bloomRadius: 40,
      bloomThreshold: 73,
    },
  },
  silver: {
    name: "Silver grain",
    detail: "Neutral scatter",
    params: {
      softness: 10,
      grain: 57,
      size: 1.3,
      roughness: 55,
      chroma: 0,
      halation: 28,
      radius: 14,
      threshold: 68,
      tint: "#ffffff",
      bloom: 19,
      bloomRadius: 48,
      bloomThreshold: 74,
    },
  },
} satisfies Record<string, { name: string; detail: string; params: FilmResponse }>;
export type FilmEmulsion = keyof typeof FILM_EMULSIONS;

export interface LayerFilm extends FilmResponse {
  emulsion: FilmEmulsion;
  format: FilmFormat;
  seed: number;
  softnessOff?: boolean;
  grainOff?: boolean;
  halationOff?: boolean;
  bloomOff?: boolean;
}

export const DEFAULT_FILM: LayerFilm = {
  emulsion: "unbacked",
  format: 35,
  seed: 47,
  ...FILM_EMULSIONS.unbacked.params,
};

function component(name: string, off: boolean | undefined, ...values: (string | number)[]) {
  return `${name}(${values.join(" ")}${off ? " off" : ""})`;
}

export function filmValue(film: LayerFilm): string {
  const dimension = (value: number) => Number(value.toFixed(6));
  return [
    film.emulsion,
    film.format,
    component("softness", film.softnessOff, film.softness),
    component("grain", film.grainOff, film.grain, dimension(film.size), film.roughness, film.chroma, film.seed),
    component("halation", film.halationOff, film.halation, dimension(film.radius), film.threshold, film.tint),
    component("bloom", film.bloomOff, film.bloom, dimension(film.bloomRadius), film.bloomThreshold),
  ].join(" ");
}

const FILM = /^(\w+) (8|16|35|65) softness\(([^()]+)\) grain\(([^()]+)\) halation\(([^()]+)\) bloom\(([^()]+)\)$/;

function settings(text: string, count: number) {
  const words = text.split(" ");
  const off = words.at(-1) === "off";
  if (off) words.pop();
  return words.length === count ? { words, off } : undefined;
}

export function parseFilm(text: string): LayerFilm | undefined {
  const match = FILM.exec(text.trim().replace(/\s+/g, " "));
  if (!match) return;
  const [, emulsion, format, soft, grained, halo, glow] = match;
  if (!Object.hasOwn(FILM_EMULSIONS, emulsion)) return;
  const s = settings(soft, 1),
    g = settings(grained, 5),
    h = settings(halo, 4),
    b = settings(glow, 3);
  if (!s || !g || !h || !b) return;
  const [softness] = s.words;
  const [grain, size, roughness, chroma, seed] = g.words;
  const [halation, radius, threshold, tint] = h.words;
  const [bloom, bloomRadius, bloomThreshold] = b.words;
  const dimension = (v: string, low: number, high: number) =>
    /^(?:\d+|\d*\.\d{1,6})$/.test(v) && Number(v) >= low && Number(v) <= high;
  if (
    ![softness, grain, roughness, chroma, halation, threshold, bloom, bloomThreshold].every(
      (v) => /^\d+$/.test(v) && Number(v) <= 100,
    )
  )
    return;
  if (!/^\d+$/.test(seed) || Number(seed) > 99999 || !/^#[0-9a-f]{6}$/i.test(tint)) return;
  if (!dimension(size, 0.3, 3) || !dimension(radius, 1, 80) || !dimension(bloomRadius, 1, 180)) return;
  return {
    emulsion: emulsion as FilmEmulsion,
    format: Number(format) as FilmFormat,
    softness: Number(softness),
    grain: Number(grain),
    size: Number(size),
    roughness: Number(roughness),
    chroma: Number(chroma),
    seed: Number(seed),
    halation: Number(halation),
    radius: Number(radius),
    threshold: Number(threshold),
    tint: tint.toLowerCase(),
    bloom: Number(bloom),
    bloomRadius: Number(bloomRadius),
    bloomThreshold: Number(bloomThreshold),
    ...(s.off ? { softnessOff: true } : {}),
    ...(g.off ? { grainOff: true } : {}),
    ...(h.off ? { halationOff: true } : {}),
    ...(b.off ? { bloomOff: true } : {}),
  };
}

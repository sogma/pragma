import { FILM_SCALE, filmValue, type LayerFilm } from "./canvasFilm.ts";

const short = (value: number) => Number(value.toFixed(6));

export function filmId(film: LayerFilm): string {
  return `film-${filmValue(film).replace(/[)#]/g, "").replaceAll(".", "_").replace(/[ (]/g, "-")}`;
}

const white = "0 0 0 0 1 0 0 0 0 1 0 0 0 0 1";
const smooth = (value: number) => {
  const v = Math.min(1, Math.max(0, value));
  return v * v * (3 - 2 * v);
};

function transfer(input: string, result: string, func: (v: number) => number) {
  const table = Array.from({ length: 65 }, (_, i) => short(func(i / 64))).join(" ");
  return `<feComponentTransfer in="${input}" result="${result}"><feFuncA type="table" tableValues="${table}"/></feComponentTransfer>`;
}

// A saturated light can scatter even when its luminance falls short.
// Take the brightest channel on opaque pixels before restoring coverage.
function highlights() {
  const channels = ["red", "green", "blue"].map((name, i) => {
    const row = [0.144, 0.396, 0.06].map((v, c) => short(v + (c === i ? 0.4 : 0))).join(" ");
    return `<feColorMatrix in="base" values="${row} 0 0 ${row} 0 0 ${row} 0 0 0 0 0 1 0" result="${name}"/>`;
  });
  return [
    ...channels,
    '<feBlend in="red" in2="green" mode="lighten"/><feBlend in2="blue" mode="lighten"/>',
    `<feColorMatrix values="${white} 1 0 0 0 0"/>`,
    '<feComposite in2="SourceGraphic" operator="in"/>',
    '<feGaussianBlur stdDeviation="0.65" result="light"/>',
    transfer("luma", "shade", (v) => 1 - smooth((v - 0.68) / 0.32)),
  ].join("");
}

function scatter(name: string, radius: number, threshold: number, gain: number, color: string) {
  const cut = 0.0092 * threshold;
  const paint = [1, 3, 5].map((i) => `0 0 0 0 ${short(Number.parseInt(color.slice(i, i + 2), 16) / 255)}`);
  return [
    transfer("light", "emission", (v) => smooth((v - cut) / Math.max(0.1, 1 - cut)) * v * v),
    `<feGaussianBlur in="emission" stdDeviation="${short(radius * 0.44)}" result="tight"/>`,
    `<feGaussianBlur in="emission" stdDeviation="${short(radius * 1.58)}"/>`,
    '<feComposite in2="tight" operator="arithmetic" k2="0.35" k3="0.65"/>',
    '<feComposite in2="emission" operator="arithmetic" k2="1" k3="-1"/>',
    '<feComposite in2="shade" operator="in"/>',
    `<feColorMatrix values="${paint.join(" ")} 0 0 0 ${short(gain)} 0" result="${name}"/>`,
  ].join("");
}

function grain(film: LayerFilm, input: string, scale: number) {
  const rough = film.roughness / 100;
  const frequency = short((0.48 - 0.2 * rough) / (film.size * scale));
  // Two octaves have a standard deviation of about 30.5 byte levels.
  // Center their alpha channel on gray to share that noise across RGB.
  const amount = ((film.grain * 0.17 * scale ** 0.28) / 30.5) * Math.sqrt(0.56 + 0.25 * rough ** 2);
  const b = short(film.chroma * 0.009);
  const shared = `${short(1 - 0.34 * b)} ${short(-0.33 * b)}`;
  // Tile a bounded patch. A group has no box to size noise by and the
  // filter region spans the largest possible canvas.
  return [
    `<feTurbulence type="fractalNoise" x="0" y="0" width="256" height="256" stitchTiles="stitch" baseFrequency="${frequency}" seed="${film.seed + 1}" numOctaves="2"/>`,
    "<feTile/>",
    `<feColorMatrix values="${b} 0 0 ${shared} 0 ${b} 0 ${shared} 0 0 ${b} ${shared} 0 0 0 0 1" result="noise"/>`,
    transfer("luma", "response", (v) => 0.08 + 0.92 * Math.sqrt(4 * v * (1 - v))),
    '<feComposite in="noise" in2="response" operator="arithmetic" k1="1" k3="-0.5" k4="0.5"/>',
    `<feComposite in2="${input}" operator="arithmetic" k2="${short(amount)}" k3="1" k4="${short(-amount / 2)}" result="grain"/>`,
  ].join("");
}

/** Work on opaque colors. Restore coverage after the adjustment layer's
 * blend, or as the last step of a layer's own adjustment. */
export function filmSteps(film: LayerFilm): string {
  const scale = FILM_SCALE[film.format];
  const soft = film.softnessOff ? 0 : film.softness / 100;
  const halo = film.halationOff ? 0 : film.halation / 100;
  const bloom = film.bloomOff ? 0 : film.bloom / 100;
  const texture = !film.grainOff && film.grain > 0;
  const steps = [
    '<feComponentTransfer in="SourceGraphic" result="base"><feFuncA type="linear" slope="255"/></feComponentTransfer>',
  ];
  let input = "base";
  if (soft) {
    steps.push(
      '<feGaussianBlur in="SourceGraphic" stdDeviation="1"/>',
      '<feComponentTransfer><feFuncA type="linear" slope="255"/></feComponentTransfer>',
      `<feComponentTransfer><feFuncA type="linear" slope="${soft}"/></feComponentTransfer>`,
      '<feComposite in2="base" operator="over" result="soft"/>',
    );
    input = "soft";
  }
  if (halo || bloom || texture)
    steps.push(`<feColorMatrix in="base" values="${white} 0.24 0.66 0.1 0 0" result="luma"/>`);
  if (halo || bloom) {
    steps.push(highlights());
    if (halo) steps.push(scatter("halo", film.radius * scale, film.threshold, halo * 2.52, film.tint));
    if (bloom)
      steps.push(scatter("bloom", film.bloomRadius * scale, film.bloomThreshold, (bloom * 220) / 255, "#ffffff"));
    if (halo && bloom) steps.push('<feComposite in2="halo" operator="arithmetic" k2="1" k3="1"/>');
    steps.push(`<feBlend in2="${input}" mode="screen" result="lit"/>`);
    input = "lit";
  }
  if (texture) steps.push(grain(film, input, scale));
  return steps.join("");
}

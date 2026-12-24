// The color scopes a picture is measured by: histogram, waveform, RGB parade
// and vectorscope, each drawn on a canvas from the same pixels. A pixel
// counts by how opaque it is, so what is transparent measures nothing.

export type ColorScope = "histogram" | "waveform" | "parade" | "vectorscope";

export interface Pixels {
  /** sRGB, four bytes to a pixel. */
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
}

type Rgb = readonly [number, number, number];

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** How many pixels hold each level of each channel, 255 to an opaque one. */
export function levelCounts(pixels: Uint8ClampedArray) {
  const bins = { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256) };
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    bins.r[pixels[i]] += alpha;
    bins.g[pixels[i + 1]] += alpha;
    bins.b[pixels[i + 2]] += alpha;
  }
  return bins;
}

/** How much of each of `columns` strips of the picture lies at each level:
 * 256 rows from the brightest down, each a share of the strip's pixels. */
export function columnLevels(
  { pixels, width, height }: Pixels,
  columns: number,
  level: (r: number, g: number, b: number) => number,
): Float32Array {
  const shares = new Float32Array(columns * 256);
  const pixel = columns / (width * height * 255);
  for (let i = 0, at = 0; i < pixels.length; i += 4, at++) {
    if (!pixels[i + 3]) continue;
    const row = 255 - Math.round(level(pixels[i], pixels[i + 1], pixels[i + 2]));
    const column = Math.floor(((at % width) * columns) / width);
    shares[row * columns + column] += pixels[i + 3] * pixel;
  }
  return shares;
}

/** A color's place on the vectorscope, blue-yellow across and red-cyan up,
 * each from -0.5 to 0.5: Rec. 709's Cb and Cr. */
export function chroma(r: number, g: number, b: number): [number, number] {
  const y = luma(r, g, b);
  return [(b - y) / 255 / 1.8556, (r - y) / 255 / 1.5748];
}

// The chroma the vectorscope's rim stands for, past its 75% targets.
const RIM = 0.62;
// The line skin tones of every shade fall near, in degrees from blue.
const SKIN = (123 * Math.PI) / 180;
const TARGETS: readonly [string, Rgb][] = [
  ["R", [191, 0, 0]],
  ["Y", [191, 191, 0]],
  ["G", [0, 191, 0]],
  ["C", [0, 191, 191]],
  ["B", [0, 0, 191]],
  ["M", [191, 0, 191]],
];

interface Inks {
  ground: string;
  grid: string;
  line: string;
  text: string;
  luma: Rgb;
  red: Rgb;
  green: Rgb;
  blue: Rgb;
}

let reader: CanvasRenderingContext2D | null | undefined;

function rgbOf(color: string): Rgb {
  reader ??= surface(1, 1).getContext("2d", { willReadFrequently: true });
  if (!reader) return [0, 0, 0];
  reader.fillStyle = color;
  reader.fillRect(0, 0, 1, 1);
  const [r, g, b] = reader.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

// From the stylesheet's tokens, the same dark ground in every theme.
function inksOf(canvas: HTMLCanvasElement): Inks {
  const style = getComputedStyle(canvas);
  const color = (name: string) => style.getPropertyValue(`--color-scope-${name}`).trim() || "gray";
  return {
    ground: color("ground"),
    grid: color("grid"),
    line: color("line"),
    text: color("text"),
    luma: rgbOf(color("luma")),
    red: rgbOf(color("red")),
    green: rgbOf(color("green")),
    blue: rgbOf(color("blue")),
  };
}

function surface(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function painted(width: number, height: number, paint: (data: Uint8ClampedArray) => void): HTMLCanvasElement {
  const canvas = surface(width, height);
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  const image = context.createImageData(width, height);
  paint(image.data);
  context.putImageData(image, 0, 0);
  return canvas;
}

function trace(picture: Pixels, columns: number, level: Parameters<typeof columnLevels>[2], ink: Rgb) {
  const shares = columnLevels(picture, columns, level);
  return painted(columns, 256, (data) => {
    shares.forEach((share, i) => {
      if (!share) return;
      data.set(ink, i * 4);
      // The first pixel at a level already shows, and a crowd fills it.
      data[i * 4 + 3] = 255 * (1 - Math.exp(-0.25 - share * 46));
    });
  });
}

/** Draws `scope` of `picture` over the whole of `canvas`, sized in CSS
 * pixels. `small` leaves the labels out. */
export function drawColorScope(
  canvas: HTMLCanvasElement,
  scope: ColorScope,
  picture: Pixels | undefined,
  { width, height, small = false }: { width: number; height: number; small?: boolean },
): void {
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext("2d");
  if (!context) return;
  const inks = inksOf(canvas);
  const { fontSize, fontFamily } = getComputedStyle(canvas);
  context.scale(scale, scale);
  context.fillStyle = inks.ground;
  context.fillRect(0, 0, width, height);
  context.font = `${fontSize} ${fontFamily}`;
  context.textBaseline = "middle";
  const plot = { context, picture, width, height, small, inks };
  if (scope === "histogram") drawHistogram(plot);
  else if (scope === "vectorscope") drawVectorscope(plot);
  else drawWaveform(plot, scope === "parade");
}

interface Plot {
  context: CanvasRenderingContext2D;
  picture: Pixels | undefined;
  width: number;
  height: number;
  small: boolean;
  inks: Inks;
}

function rule({ context }: Plot, from: readonly [number, number], to: readonly [number, number], color: string): void {
  context.strokeStyle = color;
  context.beginPath();
  context.moveTo(...from);
  context.lineTo(...to);
  context.stroke();
}

function drawHistogram(plot: Plot): void {
  const { context, picture, width, height, small, inks } = plot;
  for (let quarter = 1; quarter < 4; quarter++) {
    const x = Math.round((width * quarter) / 4) + 0.5;
    rule(plot, [x, 0], [x, height], inks.grid);
  }
  if (!picture) return;
  const { r, g, b } = levelCounts(picture.pixels);
  const curves = [r, g, b].map(smoothed);
  // Near the top level rather than at it, or a flat background's one tall
  // spike presses everything else to the floor.
  const levels = curves.flat().sort((one, other) => one - other);
  const peak = (levels[Math.floor(levels.length * 0.985)] || levels[levels.length - 1]) * 1.12;
  if (!peak) return;
  const room = height - (small ? 6 : 10);
  context.globalCompositeOperation = "lighter";
  curves.forEach((curve, channel) => {
    const ink = [inks.red, inks.green, inks.blue][channel].join(" ");
    const outline = new Path2D();
    curve.forEach((count, level) => {
      outline.lineTo((level / 255) * width, height - Math.min(1, count / peak) * room);
    });
    const area = new Path2D(outline);
    area.lineTo(width, height);
    area.lineTo(0, height);
    context.fillStyle = `rgb(${ink} / 0.5)`;
    context.fill(area);
    context.strokeStyle = `rgb(${ink} / 0.9)`;
    context.stroke(outline);
  });
}

// Curves and levels stretch a picture's values apart, which leaves gaps
// between the bins that say nothing about it.
function smoothed(bins: Uint32Array): number[] {
  return Array.from(bins, (_, level) => {
    let sum = 0;
    let weights = 0;
    for (let step = -2; step <= 2; step++) {
      const count = bins[level + step];
      if (count === undefined) continue;
      const weight = 3 - Math.abs(step);
      sum += count * weight;
      weights += weight;
    }
    return sum / weights;
  });
}

function drawWaveform(plot: Plot, parade: boolean): void {
  const { context, picture, width, height, small, inks } = plot;
  const left = small ? 0 : 30;
  const top = small ? 6 : 10;
  const across = width - left;
  const down = height - top * 2;
  context.textAlign = "right";
  context.fillStyle = inks.text;
  for (const percent of [0, 25, 50, 75, 100]) {
    const y = Math.round(top + down * (1 - percent / 100)) + (percent ? 0.5 : -0.5);
    const labeled = percent % 50 === 0;
    rule(plot, [left, y], [width, y], labeled ? inks.line : inks.grid);
    if (labeled && !small) context.fillText(String(percent), left - 6, y);
  }
  if (!picture || across <= 0) return;
  if (!parade) {
    const columns = Math.min(picture.width, Math.round(across));
    context.drawImage(trace(picture, columns, luma, inks.luma), left, top, across, down);
    return;
  }
  const gap = small ? 3 : 6;
  const each = Math.max(1, (across - gap * 2) / 3);
  const columns = Math.min(picture.width, Math.round(each));
  const channels = [
    trace(picture, columns, (r) => r, inks.red),
    trace(picture, columns, (_r, g) => g, inks.green),
    trace(picture, columns, (_r, _g, b) => b, inks.blue),
  ];
  channels.forEach((channel, index) => {
    context.drawImage(channel, left + index * (each + gap), top, each, down);
  });
}

function drawVectorscope(plot: Plot): void {
  const { context, picture, width, height, small, inks } = plot;
  const radius = Math.max(1, Math.min(width, height) / 2 - (small ? 5 : 8));
  const x = width / 2;
  const y = height / 2;
  const ring = (reach: number, color: string) => {
    context.strokeStyle = color;
    context.beginPath();
    context.arc(x, y, reach, 0, Math.PI * 2);
    context.stroke();
  };
  ring(radius, inks.line);
  ring(radius / 2, inks.grid);
  rule(plot, [x - radius, y], [x + radius, y], inks.grid);
  rule(plot, [x, y - radius], [x, y + radius], inks.grid);
  rule(plot, [x, y], [x + Math.cos(SKIN) * radius, y - Math.sin(SKIN) * radius], inks.line);
  if (picture) context.drawImage(chromaTrace(picture, inks), x - radius, y - radius, radius * 2, radius * 2);
  context.textAlign = "center";
  context.fillStyle = inks.text;
  context.strokeStyle = inks.text;
  for (const [name, color] of TARGETS) {
    const [across, up] = chroma(...color);
    const at = [x + (across / RIM) * radius, y - (up / RIM) * radius] as const;
    const side = small ? 2.5 : 4;
    context.strokeRect(at[0] - side, at[1] - side, side * 2, side * 2);
    if (small) continue;
    // Beside the box along the rim, off the way out from the middle, where
    // a strong color's trace runs.
    const angle = Math.atan2(at[1] - y, at[0] - x) + 0.42;
    context.fillText(name, at[0] + Math.cos(angle) * 15, at[1] + Math.sin(angle) * 15);
  }
}

const CELLS = 256;

// Each cell in the hue that lands there, so the trace reads without its
// targets, and a gray one in the luma ink.
function chromaTrace({ pixels, width, height }: Pixels, inks: Inks): HTMLCanvasElement {
  const counts = new Float32Array(CELLS * CELLS);
  const sums = new Float32Array(CELLS * CELLS * 3);
  for (let i = 0; i < pixels.length; i += 4) {
    const weight = pixels[i + 3] / 255;
    if (!weight) continue;
    const [across, up] = chroma(pixels[i], pixels[i + 1], pixels[i + 2]);
    const column = Math.floor((0.5 + across / RIM / 2) * CELLS);
    const cell = Math.floor((0.5 - up / RIM / 2) * CELLS) * CELLS + column;
    counts[cell] += weight;
    for (let channel = 0; channel < 3; channel++) sums[cell * 3 + channel] += pixels[i + channel] * weight;
  }
  return painted(CELLS, CELLS, (data) => {
    counts.forEach((count, cell) => {
      if (!count) return;
      const color = [0, 1, 2].map((channel) => sums[cell * 3 + channel] / count);
      const low = Math.min(...color);
      const range = Math.max(...color) - low;
      const tint = Math.min(1, range / 40);
      color.forEach((value, channel) => {
        const hue = 40 + ((value - low) / (range || 1)) * 195;
        data[cell * 4 + channel] = (1 - tint) * inks.luma[channel] + tint * hue;
      });
      data[cell * 4 + 3] = 255 * (1 - Math.exp(-0.35 - (count / (width * height)) * 17_000));
    });
  });
}

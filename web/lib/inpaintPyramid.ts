export const HOLE = 1;
export const KNOWN = 4;
export const TEXTURE_RADIUS = 5;

export interface InpaintLevel {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  // Matching gives an estimate one vote, a known color four, transparency none.
  weight: Uint8Array;
  holes: Int32Array;
  texture?: Uint8ClampedArray;
}

export function level(width: number, height: number, rgba: Uint8ClampedArray, weight: Uint8Array): InpaintLevel {
  let count = 0;
  for (let i = 0; i < weight.length; i++) if (weight[i] === HOLE) count++;
  const holes = new Int32Array(count);
  for (let i = 0, k = 0; i < weight.length; i++) if (weight[i] === HOLE) holes[k++] = i;
  return { width, height, rgba, weight, holes };
}

// Measure texture before downsampling erases it. The running sums count only
// pairs of known pixels so a selection edge can't invent a strong gradient.
function textureFeatures({ width, height, weight, rgba }: InpaintLevel) {
  const texture = new Uint8ClampedArray(weight.length * 2);
  const luma = new Uint8ClampedArray(weight.length);
  for (let i = 0; i < luma.length; i++) {
    luma[i] = (rgba[4 * i] + 2 * rgba[4 * i + 1] + rgba[4 * i + 2]) / 4;
  }
  const radius = TEXTURE_RADIUS;
  for (const axis of [0, 1]) {
    const step = axis ? width : 1;
    const sums = new Uint16Array(width);
    const counts = new Uint8Array(width);
    function row(y: number, sign: number) {
      if (y < 0 || y >= height - axis) return;
      for (let x = 0, i = y * width; x < width - 1 + axis; x++, i++) {
        if (weight[i] !== KNOWN || weight[i + step] !== KNOWN) continue;
        sums[x] += sign * Math.abs(luma[i + step] - luma[i]);
        counts[x] += sign;
      }
    }
    for (let y = 0; y < radius; y++) row(y, 1);
    for (let y = 0; y < height; y++) {
      row(y + radius, 1);
      row(y - radius - 1, -1);
      let sum = 0,
        count = 0;
      for (let x = -radius; x < width; x++) {
        if (x + radius < width) {
          sum += sums[x + radius];
          count += counts[x + radius];
        }
        if (x > radius) {
          sum -= sums[x - radius - 1];
          count -= counts[x - radius - 1];
        }
        if (x >= 0 && count) texture[2 * (y * width + x) + axis] = sum / count;
      }
    }
  }
  return texture;
}

// A single selected or transparent pixel disqualifies its whole block as a
// source, even if its color would barely change the average.
function halve(from: InpaintLevel): InpaintLevel {
  const width = Math.ceil(from.width / 2);
  const height = Math.ceil(from.height / 2);
  const rgba = new Uint8ClampedArray(width * height * 4);
  const weight = new Uint8Array(width * height);
  const texture = from.texture && new Uint8ClampedArray(width * height * 2);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      let red = 0,
        green = 0,
        blue = 0,
        horizontal = 0,
        vertical = 0,
        count = 0;
      for (let yy = y * 2; yy < Math.min(from.height, 2 * y + 2); yy++) {
        for (let xx = x * 2; xx < Math.min(from.width, 2 * x + 2); xx++) {
          const p = yy * from.width + xx;
          if (from.weight[p] === HOLE) weight[i] = HOLE;
          if (from.weight[p] !== KNOWN) continue;
          red += from.rgba[4 * p];
          green += from.rgba[4 * p + 1];
          blue += from.rgba[4 * p + 2];
          if (from.texture) {
            horizontal += from.texture[2 * p];
            vertical += from.texture[2 * p + 1];
          }
          count++;
        }
      }
      const size = Math.min(2, from.width - 2 * x) * Math.min(2, from.height - 2 * y);
      if (count === size) {
        weight[i] = KNOWN;
        rgba[4 * i] = red / count;
        rgba[4 * i + 1] = green / count;
        rgba[4 * i + 2] = blue / count;
        if (texture) {
          texture[2 * i] = horizontal / count;
          texture[2 * i + 1] = vertical / count;
        }
      }
    }
  }
  return { ...level(width, height, rgba, weight), texture };
}

export function pyramid(base: InpaintLevel, withTexture: boolean) {
  if (withTexture) base.texture = textureFeatures(base);
  const levels = [base];
  let last = base;
  while (levels.length < 7 && last.holes.length > 256 && Math.min(last.width, last.height) > 24) {
    last = halve(last);
    levels.push(last);
  }
  return levels;
}

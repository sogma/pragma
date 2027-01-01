import type { ColorGrading } from "./colorGrading.ts";
import { gradingRow, LUMA } from "./gradingPixels.ts";
import type { Drawn } from "./recolor.ts";

const kernel = [1, 4, 6, 4, 1];
const [red, green, blue] = LUMA;
export const GRADING_REACH = (kernel.length - 1) / 2;
export const GRADING_ROW_FLOATS = kernel.length * 2 + 1;

export function applyGrading(data: Drawn, width: number, height: number, grading: ColorGrading) {
  const blur = grading.detail && !grading.preview ? gradingDetailRows(data, width) : undefined;
  const grade = gradingRow(grading, width);
  for (let y = 0; y < height; y++) grade(data, y * width * 4, blur?.(y));
}

/** Read consecutive rows from top to bottom. Keep the horizontal sums until
 * the last row that needs them, as a caller can grade each row in place.
 * Divide by the blurred alpha once, so a clear neighbor contributes no color. */
export function gradingDetailRows(
  data: Drawn,
  width: number,
  allocate: (length: number) => Float32Array = (length) => new Float32Array(length),
) {
  const height = data.length / (4 * width);
  const rows = kernel.map(() => allocate(2 * width));
  const blurred = allocate(width);
  let next = 0;
  function horizontal(y: number) {
    const sums = rows[y % kernel.length];
    for (let x = 0; x < width; x++) {
      const end = Math.min(width - 1, x + GRADING_REACH);
      let light = 0;
      let alpha = 0;
      for (let i = Math.max(0, x - GRADING_REACH); i <= end; i++) {
        const at = (y * width + i) * 4;
        const weight = kernel[GRADING_REACH + i - x] * data[at + 3];
        light += weight * (red * data[at] + green * data[at + 1] + blue * data[at + 2]);
        alpha += weight;
      }
      sums[2 * x] = light;
      sums[2 * x + 1] = alpha;
    }
  }
  return (row: number) => {
    const start = Math.max(0, row - GRADING_REACH);
    const end = Math.min(height - 1, row + GRADING_REACH);
    for (next = Math.max(start, next); next <= end; next++) horizontal(next);
    for (let x = 0; x < width; x++) {
      let light = 0;
      let alpha = 0;
      for (let y = start; y <= end; y++) {
        const sums = rows[y % kernel.length];
        const weight = kernel[GRADING_REACH + y - row];
        light += weight * sums[2 * x];
        alpha += weight * sums[2 * x + 1];
      }
      blurred[x] = alpha ? light / alpha : 0;
    }
    return blurred;
  };
}
